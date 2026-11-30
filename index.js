import "dotenv/config";
import express from "express";
import cors from "cors";
import Stripe from "stripe";
import { MongoClient, ObjectId } from "mongodb";

import {
  verifyToken,
  verifyCustomer,
  verifyTechnician,
  verifyAdmin,
} from "./middleware/auth.js";

const app = express();

app.use(cors());

const PORT = process.env.PORT || 8000;

// ==========================================
// ENVIRONMENT VALIDATION
// ==========================================

if (!process.env.MONGODB_URI) {
  throw new Error("MONGODB_URI is missing");
}

if (!process.env.STRIPE_SECRET_KEY) {
  throw new Error("STRIPE_SECRET_KEY is missing");
}

if (!process.env.STRIPE_WEBHOOK_SECRET) {
  throw new Error("STRIPE_WEBHOOK_SECRET is missing");
}

// ==========================================
// STRIPE CONFIGURATION
// ==========================================

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// ==========================================
// MONGODB CONNECTION
// ==========================================

const client = new MongoClient(process.env.MONGODB_URI);

export async function connectToMongoDB() {
  try {
    await client.connect();

    console.log("You successfully connected to MongoDB!");

    return client;
  } catch (error) {
    console.error("MongoDB Connection Error:", error);
    throw error;
  }
}

const mongo_client = await connectToMongoDB();

const db = mongo_client.db("FIXMATE");

const servicesCollection = db.collection("services");
const bookingsCollection = db.collection("bookings");
const user = db.collection("user");

// ==========================================
// VERIFY CURRENT USER
// ==========================================

const verifyCurrentUser = async (req, res, next) => {
  try {
    if (!req.user?.id || !ObjectId.isValid(req.user.id)) {
      return res.status(401).send({
        message: "Invalid user token",
      });
    }

    const currentUser = await user.findOne({
      _id: new ObjectId(req.user.id),
    });

    if (!currentUser) {
      return res.status(401).send({
        message: "User account not found",
      });
    }

    if (currentUser.email !== req.user.email) {
      return res.status(401).send({
        message: "Invalid user authentication",
      });
    }

    const allowedRoles = ["admin", "customer", "technician"];

    if (!allowedRoles.includes(currentUser.role)) {
      return res.status(403).send({
        message: "Invalid user role",
      });
    }

    req.user.id = currentUser._id.toString();
    req.user.email = currentUser.email;
    req.user.role = currentUser.role;

    next();
  } catch (error) {
    console.error("Current User Verification Error:", error);

    return res.status(500).send({
      message: "Failed to verify current user",
    });
  }
};

// ==========================================
// SERVICE UPDATE ALLOWED FIELDS
// ==========================================

const allowedServiceFields = [
  "title",
  "category",
  "image",
  "description",
  "basePrice",
  "estimatedDuration",
  "serviceArea",
  "serviceMode",
  "technicianName",
  "isAvailable",
];

// ==========================================
// FULFILL STRIPE PAYMENT
// ==========================================

const fulfillPayment = async (session) => {
  if (
    !session ||
    session.mode !== "payment" ||
    session.payment_status !== "paid"
  ) {
    throw new Error("Invalid or unpaid Stripe session");
  }

  const bookingId = session.metadata?.bookingId;
  const customerEmail = session.metadata?.customerEmail;

  if (!bookingId || !ObjectId.isValid(bookingId)) {
    throw new Error("Invalid booking ID");
  }

  if (!customerEmail) {
    throw new Error("Missing customer email");
  }

  const bookingObjectId = new ObjectId(bookingId);

  const booking = await bookingsCollection.findOne({
    _id: bookingObjectId,
  });

  if (!booking) {
    throw new Error("Booking not found");
  }

  if (booking.customerEmail !== customerEmail) {
    throw new Error("Payment customer mismatch");
  }

  if (booking.status !== "completed") {
    throw new Error("Booking is not completed");
  }

  if (
    booking.paymentStatus !== "unpaid" &&
    booking.paymentStatus !== "paid"
  ) {
    throw new Error("Invalid booking payment status");
  }

  if (
    typeof booking.finalAmount !== "number" ||
    !Number.isFinite(booking.finalAmount) ||
    booking.finalAmount <= 0
  ) {
    throw new Error("Invalid booking amount");
  }

  const expectedAmount = Math.round(booking.finalAmount * 100);

  if (
    session.currency !== "usd" ||
    session.amount_total !== expectedAmount
  ) {
    throw new Error("Stripe payment amount mismatch");
  }

  const paymentIntent =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id || null;

  // Already paid: allow only the same Stripe session.
  if (booking.paymentStatus === "paid") {
    if (booking.stripeSessionId === session.id) {
      return;
    }

    throw new Error("This booking has already been paid");
  }

  const result = await bookingsCollection.updateOne(
    {
      _id: bookingObjectId,
      customerEmail,
      status: "completed",
      paymentStatus: "unpaid",
      finalAmount: booking.finalAmount,
    },
    {
      $set: {
        paymentStatus: "paid",
        stripeSessionId: session.id,
        paymentIntentId: paymentIntent,
        paidAt: new Date(),
      },
      $unset: {
        checkoutSessionId: "",
      },
    }
  );

  if (result.modifiedCount === 0) {
    const updatedBooking = await bookingsCollection.findOne({
      _id: bookingObjectId,
    });

    if (
      !updatedBooking ||
      updatedBooking.paymentStatus !== "paid" ||
      updatedBooking.stripeSessionId !== session.id
    ) {
      throw new Error("Failed to update payment status");
    }
  }
};

// ==========================================
// STRIPE WEBHOOK
// IMPORTANT: KEEP BEFORE JSON AND GLOBAL AUTH
// ==========================================

app.post(
  "/webhooks/stripe",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    const signature = req.headers["stripe-signature"];

    if (!signature) {
      return res.status(400).send({
        message: "Missing stripe-signature header",
      });
    }

    let event;

    try {
      event = stripe.webhooks.constructEvent(
        req.body,
        signature,
        process.env.STRIPE_WEBHOOK_SECRET
      );
    } catch (error) {
      console.error("Webhook signature error:", error.message);

      return res.status(400).send({
        message: "Invalid webhook signature",
      });
    }

    console.log("Stripe event received:", event.type);

    if (event.type === "checkout.session.completed") {
      const session = event.data.object;

      if (session.payment_status === "paid") {
        try {
          await fulfillPayment(session);
        } catch (error) {
          console.error("Payment fulfillment error:", error);

          return res.status(500).send({
            message: "Error fulfilling payment",
          });
        }
      }
    }

    return res.status(200).send({
      received: true,
    });
  }
);

// ==========================================
// JSON MIDDLEWARE
// ==========================================

app.use(express.json());

// ==========================================
// GLOBAL AUTHENTICATION
// ALL API REQUIRE LOGIN
// ==========================================

app.use(verifyToken, verifyCurrentUser);

// ==========================================
// HOME
// ==========================================

app.get("/", (req, res) => {
  res.send("FixMate Server is running successfully");
});

// ==========================================
// GET ALL USERS
// ==========================================

app.get(
  "/user",
  verifyToken,
  verifyCurrentUser,
  verifyAdmin,
  async (req, res) => {
    try {
      const result = await user
        .find()
        .sort({ _id: -1 })
        .toArray();

      res.send(result);
    } catch (error) {
      console.error("Get Users Error:", error);

      res.status(500).send({
        message: "Failed to get users",
      });
    }
  }
);

// ==========================================
// UPDATE USER ROLE
// ==========================================

app.patch(
  "/user/:id",
  verifyToken,
  verifyCurrentUser,
  verifyAdmin,
  async (req, res) => {
    try {
      const { id } = req.params;
      const { role } = req.body;

      const allowedRoles = ["admin", "customer", "technician"];

      if (!ObjectId.isValid(id)) {
        return res.status(400).send({
          message: "Invalid user ID",
        });
      }

      if (!allowedRoles.includes(role)) {
        return res.status(400).send({
          message: "Invalid role",
        });
      }

      if (id === req.user.id) {
        return res.status(400).send({
          message: "You cannot change your own role",
        });
      }

      const result = await user.updateOne(
        {
          _id: new ObjectId(id),
        },
        {
          $set: {
            role,
          },
        }
      );

      if (result.matchedCount === 0) {
        return res.status(404).send({
          message: "User not found",
        });
      }

      res.send({
        success: true,
        message: "User role updated successfully",
      });
    } catch (error) {
      console.error("Update Role Error:", error);

      res.status(500).send({
        message: "Failed to update role",
      });
    }
  }
);

// ==========================================
// DELETE USER
// ==========================================

app.delete(
  "/users/:id",
  verifyToken,
  verifyCurrentUser,
  verifyAdmin,
  async (req, res) => {
    try {
      const { id } = req.params;

      if (!ObjectId.isValid(id)) {
        return res.status(400).send({
          success: false,
          message: "Invalid user ID",
        });
      }

      if (id === req.user.id) {
        return res.status(400).send({
          success: false,
          message: "You cannot delete your own account",
        });
      }

      const result = await user.deleteOne({
        _id: new ObjectId(id),
      });

      if (result.deletedCount === 0) {
        return res.status(404).send({
          success: false,
          message: "User not found",
        });
      }

      res.send({
        success: true,
        message: "User deleted successfully",
      });
    } catch (error) {
      console.error("Delete User Error:", error);

      res.status(500).send({
        success: false,
        message: "Failed to delete user",
      });
    }
  }
);

// ==========================================
// CREATE SERVICE
// ==========================================

app.post(
  "/services",
  verifyToken,
  verifyCurrentUser,
  verifyTechnician,
  async (req, res) => {
    try {
      const serviceData = { ...req.body };

      delete serviceData._id;
      delete serviceData.technicianEmail;
      delete serviceData.approvalStatus;
      delete serviceData.pendingUpdates;
      delete serviceData.hasPendingUpdate;
      delete serviceData.createdAt;
      delete serviceData.updatedAt;

      const query = {
        ...serviceData,
        technicianEmail: req.user.email,
        approvalStatus: "pending",
        hasPendingUpdate: false,
        createdAt: new Date(),
      };

      const result = await servicesCollection.insertOne(query);

      res.status(201).send({
        success: true,
        message: "Service submitted for admin approval",
        insertedId: result.insertedId,
      });
    } catch (error) {
      console.error("Create Service Error:", error);

      res.status(500).send({
        success: false,
        message: "Failed to create service",
      });
    }
  }
);

// ==========================================
// UPDATE SERVICE APPROVAL STATUS
// ==========================================

app.patch(
  "/service-status/:id",
  verifyToken,
  verifyCurrentUser,
  verifyAdmin,
  async (req, res) => {
    try {
      const { id } = req.params;
      const { approvalStatus } = req.body;

      if (!ObjectId.isValid(id)) {
        return res.status(400).send({
          success: false,
          message: "Invalid service ID",
        });
      }

      if (!["accepted", "cancelled"].includes(approvalStatus)) {
        return res.status(400).send({
          success: false,
          message: "Invalid approval status",
        });
      }

      const result = await servicesCollection.updateOne(
        {
          _id: new ObjectId(id),
        },
        {
          $set: {
            approvalStatus,
          },
        }
      );

      if (result.matchedCount === 0) {
        return res.status(404).send({
          success: false,
          message: "Service not found",
        });
      }

      res.send({
        success: true,
        message: "Service approval status updated successfully",
      });
    } catch (error) {
      console.error("Service Status Error:", error);

      res.status(500).send({
        success: false,
        message: "Failed to update service status",
      });
    }
  }
);

// ==========================================
// GET TECHNICIAN SERVICES
// ==========================================

app.get(
  "/services/:email",
  verifyToken,
  verifyCurrentUser,
  verifyTechnician,
  async (req, res) => {
    try {
      const result = await servicesCollection
        .find({
          technicianEmail: req.user.email,
        })
        .toArray();

      res.send(result);
    } catch (error) {
      console.error("Get Technician Services Error:", error);

      res.status(500).send({
        message: "Failed to get services",
      });
    }
  }
);

// ==========================================
// GET SINGLE SERVICE
// ==========================================

app.get("/service/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        message: "Invalid service ID",
      });
    }

    const result = await servicesCollection.findOne({
      _id: new ObjectId(id),
    });

    if (!result) {
      return res.status(404).send({
        message: "Service not found",
      });
    }

    res.send(result);
  } catch (error) {
    console.error("Get Service Error:", error);

    res.status(500).send({
      message: "Failed to get service",
    });
  }
});

// ==========================================
// DELETE SERVICE
// ==========================================

app.delete(
  "/serviceDelete/:id",
  verifyToken,
  verifyCurrentUser,
  verifyTechnician,
  async (req, res) => {
    try {
      const { id } = req.params;

      if (!ObjectId.isValid(id)) {
        return res.status(400).send({
          message: "Invalid service ID",
        });
      }

      const existingService = await servicesCollection.findOne({
        _id: new ObjectId(id),
      });

      if (!existingService) {
        return res.status(404).send({
          message: "Service not found",
        });
      }

      if (existingService.technicianEmail !== req.user.email) {
        return res.status(403).send({
          message: "You can only delete your own services",
        });
      }

      const result = await servicesCollection.deleteOne({
        _id: new ObjectId(id),
        technicianEmail: req.user.email,
      });

      if (result.deletedCount === 0) {
        return res.status(404).send({
          message: "Service not found",
        });
      }

      res.send({
        success: true,
        message: "Service deleted successfully",
        deletedCount: result.deletedCount,
      });
    } catch (error) {
      console.error("Delete Service Error:", error);

      res.status(500).send({
        message: "Failed to delete service",
      });
    }
  }
);

// ==========================================
// TECHNICIAN UPDATE SERVICE
// SEND FOR ADMIN APPROVAL
// ==========================================

app.patch(
  "/service/:id",
  verifyToken,
  verifyCurrentUser,
  verifyTechnician,
  async (req, res) => {
    try {
      const { id } = req.params;

      if (!ObjectId.isValid(id)) {
        return res.status(400).send({
          success: false,
          message: "Invalid service ID",
        });
      }

      const existingService = await servicesCollection.findOne({
        _id: new ObjectId(id),
      });

      if (!existingService) {
        return res.status(404).send({
          success: false,
          message: "Service not found",
        });
      }

      if (existingService.technicianEmail !== req.user.email) {
        return res.status(403).send({
          success: false,
          message: "You can only update your own services",
        });
      }

      const updatedService = {};

      allowedServiceFields.forEach((field) => {
        if (req.body[field] !== undefined) {
          updatedService[field] = req.body[field];
        }
      });

      if (Object.keys(updatedService).length === 0) {
        return res.status(400).send({
          success: false,
          message: "No valid service fields provided",
        });
      }

      const result = await servicesCollection.updateOne(
        {
          _id: new ObjectId(id),
          technicianEmail: req.user.email,
        },
        {
          $set: {
            pendingUpdates: updatedService,
            hasPendingUpdate: true,
            updatedAt: new Date(),
          },
        }
      );

      if (result.matchedCount === 0) {
        return res.status(404).send({
          success: false,
          message: "Service not found",
        });
      }

      res.send({
        success: true,
        message: "Service update submitted for admin approval",
      });
    } catch (error) {
      console.error("Service Update Error:", error);

      res.status(500).send({
        success: false,
        message: "Failed to submit service update",
      });
    }
  }
);

// ==========================================
// GET ALL PUBLIC SERVICES
// SEARCH, FILTER AND SORT
// ==========================================

app.get("/services", async (req, res) => {
  try {
    const { search, category, serviceMode, sort } = req.query;

    const query = {
      approvalStatus: "accepted",
      isAvailable: true,
    };

    if (typeof search === "string" && search.trim()) {
      const safeSearch = search
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

      query.$or = [
        {
          title: {
            $regex: safeSearch,
            $options: "i",
          },
        },
        {
          category: {
            $regex: safeSearch,
            $options: "i",
          },
        },
      ];
    }

    const categoryMap = {
      smartphone: ["Smartphone"],
      "laptop-pc": ["Laptop & PC"],
      ac: ["AC", "Air Conditioner"],
      refrigerator: ["Refrigerator"],
      tv: ["TV", "Television"],
      "washing-machine": ["Washing Machine"],
      electrical: ["Electrical"],
    };

    if (typeof category === "string" && category.trim()) {
      const selectedCategory = categoryMap[category.toLowerCase()];

      if (selectedCategory) {
        query.category = {
          $in: selectedCategory.map(
            (item) => new RegExp(`^${item}$`, "i")
          ),
        };
      } else {
        const safeCategory = category
          .trim()
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

        query.category = {
          $regex: `^${safeCategory}$`,
          $options: "i",
        };
      }
    }

    if (typeof serviceMode === "string" && serviceMode.trim()) {
      const safeMode = serviceMode
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

      query.serviceMode = {
        $regex: `^${safeMode}$`,
        $options: "i",
      };
    }

    let sortOption = { _id: -1 };

    if (sort === "price-asc") {
      sortOption = {
        basePrice: 1,
        _id: -1,
      };
    } else if (sort === "price-desc") {
      sortOption = {
        basePrice: -1,
        _id: -1,
      };
    } else if (sort === "newest") {
      sortOption = {
        _id: -1,
      };
    }

    const result = await servicesCollection
      .find(query)
      .sort(sortOption)
      .toArray();

    res.send(result);
  } catch (error) {
    console.error("Get Services Error:", error);

    res.status(500).send({
      success: false,
      message: "Failed to fetch services",
    });
  }
});

// ==========================================
// CREATE BOOKING
// PREVENT DUPLICATE ACTIVE REQUESTS
// ==========================================

app.post(
  "/booking",
  verifyToken,
  verifyCurrentUser,
  verifyCustomer,
  async (req, res) => {
    try {
      const { serviceId } = req.body;

      if (!serviceId || !ObjectId.isValid(serviceId)) {
        return res.status(400).send({
          success: false,
          message: "Valid service ID is required",
        });
      }

      const service = await servicesCollection.findOne({
        _id: new ObjectId(serviceId),
        approvalStatus: "accepted",
        isAvailable: true,
      });

      if (!service) {
        return res.status(404).send({
          success: false,
          message: "Service is not available for booking",
        });
      }

      const existingBooking = await bookingsCollection.findOne({
        serviceId: service._id.toString(),
        customerEmail: req.user.email,
        status: {
          $in: ["requested", "accepted", "in-progress"],
        },
      });

      if (existingBooking) {
        return res.status(409).send({
          success: false,
          message: "You already have an active request for this service",
        });
      }

      const bookingData = {
        ...req.body,
      };

      delete bookingData._id;
      delete bookingData.technicianEmail;
      delete bookingData.customerEmail;
      delete bookingData.status;
      delete bookingData.approvalStatus;
      delete bookingData.finalAmount;
      delete bookingData.paymentStatus;
      delete bookingData.paidAt;
      delete bookingData.paymentIntentId;
      delete bookingData.stripeSessionId;
      delete bookingData.checkoutSessionId;
      delete bookingData.createdAt;
      delete bookingData.updatedAt;
      delete bookingData.cancelledAt;
      delete bookingData.serviceTitle;
      delete bookingData.basePrice;

      const newBooking = {
        ...bookingData,

        serviceId: service._id.toString(),
        serviceTitle: service.title,
        basePrice: service.basePrice,

        technicianEmail: service.technicianEmail,
        customerEmail: req.user.email,

        status: "requested",
        paymentStatus: "unpaid",

        createdAt: new Date(),
      };

      const result = await bookingsCollection.insertOne(newBooking);

      res.status(201).send({
        success: true,
        message: "Booking request submitted successfully",
        insertedId: result.insertedId,
      });
    } catch (error) {
      console.error("Create Booking Error:", error);

      res.status(500).send({
        success: false,
        message: "Failed to create booking",
      });
    }
  }
);

// ==========================================
// GET CUSTOMER BOOKINGS
// ==========================================

app.get(
  "/booking/:email",
  verifyToken,
  verifyCurrentUser,
  verifyCustomer,
  async (req, res) => {
    try {
      const result = await bookingsCollection
        .find({
          customerEmail: req.user.email,
        })
        .toArray();

      res.send(result);
    } catch (error) {
      console.error("Get Customer Bookings Error:", error);

      res.status(500).send({
        message: "Failed to get bookings",
      });
    }
  }
);

// ==========================================
// GET ALL BOOKINGS - ADMIN
// ==========================================

app.get(
  "/booking",
  verifyToken,
  verifyCurrentUser,
  verifyAdmin,
  async (req, res) => {
    try {
      const result = await bookingsCollection.find().toArray();

      res.send(result);
    } catch (error) {
      console.error("Get All Bookings Error:", error);

      res.status(500).send({
        message: "Failed to get bookings",
      });
    }
  }
);

// ==========================================
// GET TECHNICIAN BOOKINGS
// ==========================================

app.get(
  "/technician-bookings/:email",
  verifyToken,
  verifyCurrentUser,
  verifyTechnician,
  async (req, res) => {
    try {
      const result = await bookingsCollection
        .find({
          technicianEmail: req.user.email,
        })
        .sort({ _id: -1 })
        .toArray();

      res.send(result);
    } catch (error) {
      console.error("Get Technician Bookings Error:", error);

      res.status(500).send({
        message: "Failed to get technician bookings",
      });
    }
  }
);

// ==========================================
// UPDATE BOOKING STATUS
// ==========================================

app.patch(
  "/booking-status/:id",
  verifyToken,
  verifyCurrentUser,
  verifyTechnician,
  async (req, res) => {
    try {
      const { id } = req.params;
      const { status, finalAmount } = req.body;

      if (!ObjectId.isValid(id)) {
        return res.status(400).send({
          message: "Invalid booking ID",
        });
      }

      const booking = await bookingsCollection.findOne({
        _id: new ObjectId(id),
      });

      if (!booking) {
        return res.status(404).send({
          message: "Booking not found",
        });
      }

      if (booking.technicianEmail !== req.user.email) {
        return res.status(403).send({
          message: "You can only update bookings assigned to you",
        });
      }

      if (booking.paymentStatus === "paid") {
        return res.status(400).send({
          message: "Paid booking cannot be modified",
        });
      }

      const allowedTransitions = {
        requested: ["accepted", "rejected", "cancelled"],
        accepted: ["in-progress"],
        "in-progress": ["completed"],
      };

      const updateData = {};

      if (status !== undefined) {
        const allowedStatus = [
          "requested",
          "accepted",
          "rejected",
          "in-progress",
          "completed",
          "cancelled",
        ];

        if (!allowedStatus.includes(status)) {
          return res.status(400).send({
            message: "Invalid status",
          });
        }

        const allowedNext = allowedTransitions[booking.status];

        if (!allowedNext || !allowedNext.includes(status)) {
          return res.status(400).send({
            message: `Invalid status transition from "${booking.status}" to "${status}"`,
          });
        }

        updateData.status = status;
      }

      if (finalAmount !== undefined && status !== "completed") {
        return res.status(400).send({
          message: "Final amount can only be set when completing a job",
        });
      }

      if (status === "completed") {
        const finalAmt =
          finalAmount !== undefined
            ? finalAmount
            : booking.finalAmount > 0
              ? booking.finalAmount
              : booking.basePrice;

        if (
          typeof finalAmt !== "number" ||
          !Number.isFinite(finalAmt) ||
          finalAmt <= 0
        ) {
          return res.status(400).send({
            message: "A valid final amount greater than 0 is required",
          });
        }

        updateData.finalAmount = finalAmt;
        updateData.paymentStatus = "unpaid";
      }

      if (finalAmount !== undefined && status !== "completed") {
        return res.status(400).send({
          message: "Invalid final amount update",
        });
      }

      if (Object.keys(updateData).length === 0) {
        return res.status(400).send({
          message: "Nothing to update",
        });
      }

      const result = await bookingsCollection.updateOne(
        {
          _id: new ObjectId(id),
          technicianEmail: req.user.email,
          status: booking.status,
          paymentStatus: {
            $ne: "paid",
          },
        },
        {
          $set: updateData,
        }
      );

      if (result.matchedCount === 0) {
        return res.status(409).send({
          message: "Booking was modified. Please refresh and try again",
        });
      }

      res.send({
        success: true,
        message: "Booking updated successfully",
      });
    } catch (error) {
      console.error("Booking Update Error:", error);

      res.status(500).send({
        message: "Failed to update booking",
      });
    }
  }
);

// ==========================================
// CUSTOMER CANCEL BOOKING
// ==========================================

app.delete(
  "/bookingDelete/:id",
  verifyToken,
  verifyCurrentUser,
  verifyCustomer,
  async (req, res) => {
    try {
      const { id } = req.params;

      if (!ObjectId.isValid(id)) {
        return res.status(400).send({
          success: false,
          message: "Invalid booking ID",
        });
      }

      const result = await bookingsCollection.updateOne(
        {
          _id: new ObjectId(id),
          customerEmail: req.user.email,
          status: "requested",
          paymentStatus: {
            $ne: "paid",
          },
        },
        {
          $set: {
            status: "cancelled",
            cancelledAt: new Date(),
          },
        }
      );

      if (result.matchedCount === 0) {
        const booking = await bookingsCollection.findOne({
          _id: new ObjectId(id),
        });

        if (!booking) {
          return res.status(404).send({
            success: false,
            message: "Booking not found",
          });
        }

        if (booking.customerEmail !== req.user.email) {
          return res.status(403).send({
            success: false,
            message: "You can only cancel your own bookings",
          });
        }

        return res.status(400).send({
          success: false,
          message: "Only requested bookings can be cancelled",
        });
      }

      res.send({
        success: true,
        message: "Booking cancelled successfully",
        deletedCount: result.matchedCount,
      });
    } catch (error) {
      console.error("Cancel Booking Error:", error);

      res.status(500).send({
        success: false,
        message: "Failed to cancel booking",
      });
    }
  }
);

// ==========================================
// GET PENDING SERVICE UPDATES
// ==========================================

app.get(
  "/pending-service-updates",
  verifyToken,
  verifyCurrentUser,
  verifyAdmin,
  async (req, res) => {
    try {
      const result = await servicesCollection
        .find({
          hasPendingUpdate: true,
        })
        .sort({
          updatedAt: -1,
        })
        .toArray();

      res.send(result);
    } catch (error) {
      console.error("Pending Service Updates Error:", error);

      res.status(500).send({
        success: false,
        message: "Failed to get pending service updates",
      });
    }
  }
);

// ==========================================
// ADMIN REVIEW SERVICE UPDATES
// ==========================================

app.patch(
  "/service-update-review/:id",
  verifyToken,
  verifyCurrentUser,
  verifyAdmin,
  async (req, res) => {
    try {
      const { id } = req.params;
      const { action } = req.body;

      if (!ObjectId.isValid(id)) {
        return res.status(400).send({
          success: false,
          message: "Invalid service ID",
        });
      }

      if (!["approve", "reject"].includes(action)) {
        return res.status(400).send({
          success: false,
          message: "Invalid action",
        });
      }

      const service = await servicesCollection.findOne({
        _id: new ObjectId(id),
        hasPendingUpdate: true,
      });

      if (!service) {
        return res.status(404).send({
          success: false,
          message: "Pending update not found",
        });
      }

      if (action === "approve") {
        const safeUpdates = {};

        allowedServiceFields.forEach((field) => {
          if (service.pendingUpdates?.[field] !== undefined) {
            safeUpdates[field] = service.pendingUpdates[field];
          }
        });

        const result = await servicesCollection.updateOne(
          {
            _id: new ObjectId(id),
            hasPendingUpdate: true,
            technicianEmail: service.technicianEmail,
          },
          {
            $set: {
              ...safeUpdates,
              technicianEmail: service.technicianEmail,
              hasPendingUpdate: false,
              approvalStatus: "accepted",
              updatedAt: new Date(),
            },
            $unset: {
              pendingUpdates: "",
            },
          }
        );

        if (result.matchedCount === 0) {
          return res.status(409).send({
            success: false,
            message: "Service update was already reviewed",
          });
        }
      } else {
        const result = await servicesCollection.updateOne(
          {
            _id: new ObjectId(id),
            hasPendingUpdate: true,
          },
          {
            $set: {
              hasPendingUpdate: false,
            },
            $unset: {
              pendingUpdates: "",
            },
          }
        );

        if (result.matchedCount === 0) {
          return res.status(409).send({
            success: false,
            message: "Service update was already reviewed",
          });
        }
      }

      res.send({
        success: true,
        message:
          action === "approve"
            ? "Service update approved successfully"
            : "Service update rejected successfully",
      });
    } catch (error) {
      console.error("Service Review Error:", error);

      res.status(500).send({
        success: false,
        message: "Failed to review service update",
      });
    }
  }
);

// ==========================================
// CREATE STRIPE CHECKOUT SESSION
// ==========================================

app.post(
  "/create-checkout-session",
  verifyToken,
  verifyCurrentUser,
  verifyCustomer,
  async (req, res) => {
    try {
      const { bookingId } = req.body;

      if (!bookingId || !ObjectId.isValid(bookingId)) {
        return res.status(400).send({
          message: "Invalid booking ID",
        });
      }

      const bookingObjectId = new ObjectId(bookingId);

      const bookingData = await bookingsCollection.findOne({
        _id: bookingObjectId,
      });

      if (!bookingData) {
        return res.status(404).send({
          message: "Booking not found",
        });
      }

      if (bookingData.customerEmail !== req.user.email) {
        return res.status(403).send({
          message: "You can only pay for your own bookings",
        });
      }

      if (bookingData.status !== "completed") {
        return res.status(400).send({
          message: "Only completed bookings can be paid",
        });
      }

      if (bookingData.paymentStatus === "paid") {
        return res.status(400).send({
          message: "This booking has already been paid",
        });
      }

      if (bookingData.paymentStatus !== "unpaid") {
        return res.status(400).send({
          message: "Payment is only allowed for unpaid bookings",
        });
      }

      if (
        typeof bookingData.finalAmount !== "number" ||
        !Number.isFinite(bookingData.finalAmount) ||
        bookingData.finalAmount <= 0
      ) {
        return res.status(400).send({
          message: "Invalid booking amount",
        });
      }

      // Reuse an existing open Checkout Session.
      if (bookingData.checkoutSessionId) {
        try {
          const existingSession =
            await stripe.checkout.sessions.retrieve(
              bookingData.checkoutSessionId
            );

          if (
            existingSession.status === "open" &&
            existingSession.url
          ) {
            return res.send({
              url: existingSession.url,
            });
          }

          if (existingSession.payment_status === "paid") {
            await fulfillPayment(existingSession);

            return res.status(400).send({
              message: "This booking has already been paid",
            });
          }
        } catch (error) {
          console.error(
            "Existing Checkout Session Error:",
            error.message
          );
        }

        await bookingsCollection.updateOne(
          {
            _id: bookingObjectId,
            paymentStatus: "unpaid",
          },
          {
            $unset: {
              checkoutSessionId: "",
            },
          }
        );
      }

      const stripeAmount = Math.round(
        bookingData.finalAmount * 100
      );

      const clientUrl = (
        process.env.CLIENT_URL || "http://localhost:3000"
      ).replace(/\/$/, "");

      const session = await stripe.checkout.sessions.create({
        mode: "payment",

        customer_email: bookingData.customerEmail,

        metadata: {
          bookingId: bookingData._id.toString(),
          customerEmail: bookingData.customerEmail,
        },

        line_items: [
          {
            price_data: {
              currency: "usd",

              product_data: {
                name: bookingData.serviceTitle || "FixMate Service",
              },

              unit_amount: stripeAmount,
            },

            quantity: 1,
          },
        ],

        success_url: `${clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,

        cancel_url: `${clientUrl}/payment/cancel`,
      });

      await bookingsCollection.updateOne(
        {
          _id: bookingObjectId,
          customerEmail: req.user.email,
          status: "completed",
          paymentStatus: "unpaid",
          finalAmount: bookingData.finalAmount,
        },
        {
          $set: {
            checkoutSessionId: session.id,
          },
        }
      );

      if (!session.url) {
        return res.status(500).send({
          message: "Stripe Checkout URL was not generated",
        });
      }

      console.log("Stripe Checkout Session Created:", session.id);

      return res.send({
        url: session.url,
      });
    } catch (error) {
      console.error("Create Checkout Session Error:", error);

      return res.status(500).send({
        message: "Failed to create checkout session",
      });
    }
  }
);

// ==========================================
// VERIFY STRIPE SESSION
// ==========================================

app.get(
  "/verify-session",
  verifyToken,
  verifyCurrentUser,
  verifyCustomer,
  async (req, res) => {
    try {
      const { session_id } = req.query;

      if (!session_id || typeof session_id !== "string") {
        return res.status(400).send({
          success: false,
          message: "Session ID is required",
        });
      }

      const session = await stripe.checkout.sessions.retrieve(
        session_id
      );

      if (
        session.mode !== "payment" ||
        session.payment_status !== "paid"
      ) {
        return res.status(400).send({
          success: false,
          message: "Payment has not been completed",
        });
      }

      const bookingId = session.metadata?.bookingId;

      if (!bookingId || !ObjectId.isValid(bookingId)) {
        return res.status(400).send({
          success: false,
          message: "Invalid booking ID",
        });
      }

      const booking = await bookingsCollection.findOne({
        _id: new ObjectId(bookingId),
      });

      if (!booking) {
        return res.status(404).send({
          success: false,
          message: "Booking not found",
        });
      }

      if (booking.customerEmail !== req.user.email) {
        return res.status(403).send({
          success: false,
          message: "You cannot access this payment",
        });
      }

      if (session.metadata?.customerEmail !== req.user.email) {
        return res.status(403).send({
          success: false,
          message: "Payment customer mismatch",
        });
      }

      await fulfillPayment(session);

      const paymentIntent =
        typeof session.payment_intent === "string"
          ? session.payment_intent
          : session.payment_intent?.id || "";

      return res.send({
        success: true,

        payment: {
          bookingId: booking._id.toString(),
          serviceTitle: booking.serviceTitle,
          customerEmail: booking.customerEmail,

          amount: session.amount_total / 100,

          paymentStatus: "Paid",

          transactionId: paymentIntent || session.id,

          paymentDate: new Date(
            session.created * 1000
          ).toISOString(),

          paymentMethod:
            session.payment_method_types?.join(", ") || "Stripe",
        },
      });
    } catch (error) {
      console.error("Verify Payment Error:", error);

      res.status(500).send({
        success: false,
        message: "Payment verification failed",
      });
    }
  }
);

// ==========================================
// ADMIN PAYMENTS
// ==========================================

app.get(
  "/admin/payments",
  verifyToken,
  verifyCurrentUser,
  verifyAdmin,
  async (req, res) => {
    try {
      const result = await bookingsCollection
        .find({
          paymentStatus: "paid",
        })
        .sort({
          paidAt: -1,
        })
        .toArray();

      res.send({
        success: true,
        payments: result,
      });
    } catch (error) {
      console.error("Admin Payments Error:", error);

      res.status(500).send({
        success: false,
        message: "Failed to fetch payments",
      });
    }
  }
);

// ==========================================
// START SERVER
// ==========================================

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});

export default app;