import "dotenv/config";
import express from "express";
import cors from "cors";
import jwt from "jsonwebtoken";
import Stripe from "stripe";
import {
  verifyToken,
  verifyCustomer,
  verifyTechnician,
  verifyAdmin,
} from "./middleware/auth.js";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const app = express();

app.use(cors());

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

app.use(express.json());

const PORT = process.env.PORT || 8000;

import { MongoClient, ObjectId } from "mongodb";

const client = new MongoClient(process.env.MONGODB_URI);

export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.error(err);
    throw err 
  }
}

const mongo_client = await connectToMongoDB();
const db = mongo_client.db("FIXMATE");

const servicesCollection = db.collection("services");
const bookingsCollection = db.collection("bookings");
const user = db.collection("user");

const fulfillPayment = async (session) => {
  const bookingId = session.metadata.bookingId;

  if (!bookingId || !ObjectId.isValid(bookingId)) {
    throw new Error("Invalid booking ID");
  }

  const result = await bookingsCollection.updateOne(
    {
      _id: new ObjectId(bookingId),
      paymentStatus: "unpaid",
    },
    {
      $set: {
        paymentStatus: "paid",
        stripeSessionId: session.id,
        paymentIntentId: session.payment_intent,
        paidAt: new Date(),
      },
    }
  );

  if (result.matchedCount === 0) {
    const booking = await bookingsCollection.findOne({
      _id: new ObjectId(bookingId),
    });

    if (!booking) {
      throw new Error("Booking not found");
    }

    if (booking.paymentStatus !== "paid") {
      throw new Error("Failed to update payment status");
    }
  }
};

app.get("/", (req, res) => {
  res.send("FixMate Server is running successfully");
});

app.get("/user", verifyToken, verifyAdmin, async (req, res) => {
  const result = await user
    .find()
    .sort({ _id: -1 })
    .toArray();

  res.send(result);
});

app.patch("/user/:id", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const id = req.params.id;
    const { role } = req.body;

    const allowedRoles = ["admin", "customer", "technician"];

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid user ID" });
    }

    if (!allowedRoles.includes(role)) {
      return res.status(400).send({ message: "Invalid role" });
    }

    const query = { _id: new ObjectId(id) };

    const updateDoc = {
      $set: {
        role: role,
      },
    };

    const result = await user.updateOne(query, updateDoc);

    res.send(result);
  } catch (error) {
    res.status(500).send({ message: "Failed to update role" });
  }
});

app.delete("/users/:id", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { id } = req.params;

    const result = await user.deleteOne({
      _id: new ObjectId(id),
    });

    if (result.deletedCount === 0) {
      return res.status(404).send({
        message: "User not found",
      });
    }

    res.send({
      success: true,
      message: "User deleted successfully",
    });
  } catch (error) {
    console.error("Delete user error:", error);

    res.status(500).send({
      success: false,
      message: "Failed to delete user",
    });
  }
});

// http://localhost:8000/services
app.post("/services", verifyToken, verifyTechnician, async (req, res) => {
  const query = {
    ...req.body,
    technicianEmail: req.user.email,
  };
  const result = await servicesCollection.insertOne(query);
  res.send(result);
});

// Update Service Status new
// Update Service Approval Status
app.patch("/service-status/:id", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { approvalStatus } = req.body;

    console.log("Service ID:", id);
    console.log("Approval Status:", approvalStatus);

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
      { _id: new ObjectId(id) },
      {
        $set: {
          approvalStatus: approvalStatus,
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
      message: error.message,
    });
  }
});

app.get("/services/:email", verifyToken, verifyTechnician, async (req, res) => {
  const email = req.user.email;

  const query = { technicianEmail: email };

  const result = await servicesCollection.find(query).toArray();

  res.send(result);
});

app.get("/service/:id", async (req, res) => {
  const id = req.params.id;
  const query = { _id: new ObjectId(id) };
  const result = await servicesCollection.findOne(query);
  res.send(result);
});

app.delete("/serviceDelete/:id", verifyToken, verifyTechnician, async (req, res) => {
  try {
    const { id } = req.params;

    console.log("Received Service ID:", id);

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        message: "Invalid service ID",
      });
    }

    // Verify technician owns this service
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
        message: "Forbidden. You can only delete your own services.",
      });
    }

    const result = await servicesCollection.deleteOne({
      _id: new ObjectId(id),
    });

    console.log("Delete Result:", result);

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
    console.error("Delete Error:", error);

    res.status(500).send({
      message: "Internal server error",
    });
  }
});

// Technician Update Service - Send for Admin Approval
app.patch("/service/:id", verifyToken, verifyTechnician, async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        success: false,
        message: "Invalid service ID",
      });
    }

    // Verify technician owns this service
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
        message: "Forbidden. You can only update your own services.",
      });
    }

    const updatedService = { ...req.body };

    // Protected fields remove
    delete updatedService._id;
    delete updatedService.approvalStatus;
    delete updatedService.pendingUpdates;
    delete updatedService.hasPendingUpdate;

    const result = await servicesCollection.updateOne(
      { _id: new ObjectId(id) },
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
});

// Get All Public Services with Server-side Search, Filter and Sorting
app.get("/services", async (req, res) => {
  try {
    const { search, category, serviceMode, sort } = req.query;

    // Only accepted and available services
    const query = {
      approvalStatus: "accepted",
      isAvailable: true,
    };

    // Search by title or category
    if (typeof search === "string" && search.trim()) {
      const safeSearch = search
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

      query.$or = [
        { title: { $regex: safeSearch, $options: "i" } },
        { category: { $regex: safeSearch, $options: "i" } },
      ];
    }

    // Category mapping
    const categoryMap = {
      smartphone: ["Smartphone"],
      "laptop-pc": ["Laptop & PC"],
      ac: ["AC", "Air Conditioner"],
      refrigerator: ["Refrigerator"],
      tv: ["TV", "Television"],
      "washing-machine": ["Washing Machine"],
      electrical: ["Electrical"],
    };

    // Category filter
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

    // Service Mode filter
    if (typeof serviceMode === "string" && serviceMode.trim()) {
      const safeMode = serviceMode
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

      query.serviceMode = {
        $regex: `^${safeMode}$`,
        $options: "i",
      };
    }

    // Sorting
    let sortOption = { _id: -1 };

    if (sort === "price-asc") {
      sortOption = { basePrice: 1, _id: -1 };
    } else if (sort === "price-desc") {
      sortOption = { basePrice: -1, _id: -1 };
    } else if (sort === "newest") {
      sortOption = { _id: -1 };
    }

    // MongoDB query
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

// Create Booking - Prevent Duplicate Active Requests
app.post("/booking", verifyToken, verifyCustomer, async (req, res) => {
  try {
    const data = req.body;

    const { serviceId } = data;
    const customerEmail = req.user.email;

    // Validate required fields
    if (!serviceId || !customerEmail) {
      return res.status(400).send({
        success: false,
        message: "Service ID and customer email are required",
      });
    }

    // Check existing active booking
    const existingBooking = await bookingsCollection.findOne({
      serviceId: serviceId,
      customerEmail: customerEmail,
      status: {
        $in: ["requested", "accepted", "in-progress"],
      },
    });

    // Prevent duplicate booking
    if (existingBooking) {
      return res.status(409).send({
        success: false,
        message:
          "You already have an active request for this service",
      });
    }

    // Create new booking
    const bookingData = {
      ...data,
      status: "requested",
      createdAt: new Date(),
    };

    const result = await bookingsCollection.insertOne(bookingData);

    return res.status(201).send({
      success: true,
      message: "Booking request submitted successfully",
      insertedId: result.insertedId,
    });
  } catch (error) {
    console.error("Create Booking Error:", error);

    return res.status(500).send({
      success: false,
      message: "Failed to create booking",
    });
  }
});

app.get("/booking/:email", verifyToken, verifyCustomer, async (req, res) => {
  const email = req.user.email;

  const query = {
    customerEmail: email,
  };

  const result = await bookingsCollection.find(query).toArray();

  res.send(result);
});

app.get("/booking", verifyToken, verifyAdmin, async (req, res) => {
  const result = await bookingsCollection.find().toArray();
  res.send(result);
});

app.get("/technician-bookings/:email", verifyToken, verifyTechnician, async (req, res) => {
  try {
    const email = req.user.email;

    const query = {
      technicianEmail: email,
    };

    const result = await bookingsCollection
      .find(query)
      .sort({ _id: -1 })
      .toArray();

    res.send(result);
  } catch (error) {
    console.error(error);
    res.status(500).send({
      message: "Failed to get technician bookings",
    });
  }
});

app.patch("/booking-status/:id", verifyToken, verifyTechnician, async (req, res) => {
  try {
    const { id } = req.params;
    const { status, finalAmount } = req.body;

    const technicianEmail = req.user.email;

    // Find booking and verify ownership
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

    // Only the technician who owns the booking can update its status
    if (booking.technicianEmail !== technicianEmail) {
      return res.status(403).send({
        message: "Forbidden. You can only update bookings assigned to you.",
      });
    }

    const allowedTransitions = {
      requested: ["accepted", "rejected", "cancelled"],
      accepted: ["in-progress"],
      "in-progress": ["completed"],
    };

    const updateData = {};

    // Status update with transition enforcement
    if (status !== undefined) {
      const allowedStatus = [
        "requested",
        "pending",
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

      const currentStatus = booking.status;
      const allowedNext = allowedTransitions[currentStatus];

      if (!allowedNext || !allowedNext.includes(status)) {
        return res.status(400).send({
          message: `Invalid status transition from "${currentStatus}" to "${status}"`,
        });
      }

      updateData.status = status;
    }

    // Final Amount update - required when completing, must be > 0
    if (finalAmount !== undefined) {
      if (
        typeof finalAmount !== "number" ||
        !Number.isFinite(finalAmount) ||
        finalAmount <= 0
      ) {
        return res.status(400).send({
          message: "Invalid final amount. Must be greater than 0.",
        });
      }

      updateData.finalAmount = finalAmount;
    }

    // When completing a job, finalAmount is required and must be > 0
    if (status === "completed") {
      const finalAmt =
        finalAmount !== undefined ? finalAmount : booking.finalAmount;
      if (
        typeof finalAmt !== "number" ||
        !Number.isFinite(finalAmt) ||
        finalAmt <= 0
      ) {
        return res.status(400).send({
          message: "A valid finalAmount greater than 0 is required when completing a job.",
        });
      }
      if (finalAmount === undefined && booking.finalAmount <= 0) {
        updateData.finalAmount = booking.basePrice || 0;
      }
    }

    if (Object.keys(updateData).length === 0) {
      return res.status(400).send({
        message: "Nothing to update",
      });
    }

    const result = await bookingsCollection.updateOne(
      { _id: new ObjectId(id) },
      {
        $set: updateData,
      }
    );

    if (result.matchedCount === 0) {
      return res.status(404).send({
        message: "Booking not found",
      });
    }

    res.send({
      success: true,
      message: "Booking updated successfully",
      result,
    });
  } catch (error) {
    console.error("Booking Update Error:", error);

    res.status(500).send({
      message: "Failed to update booking",
    });
  }
});

app.delete("/bookingDelete/:id", verifyToken, verifyCustomer, async (req, res) => {
  try {
    const id = req.params.id;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        success: false,
        message: "Invalid booking ID",
      });
    }

    const booking = await bookingsCollection.findOne({
      _id: new ObjectId(id),
    });

    if (!booking) {
      return res.status(404).send({
        success: false,
        message: "Booking not found",
      });
    }

    // Only the customer who owns the booking can cancel it
    if (booking.customerEmail !== req.user.email) {
      return res.status(403).send({
        success: false,
        message: "Forbidden. You can only cancel your own bookings.",
      });
    }

    // Only requested bookings can be cancelled
    if (booking.status !== "requested") {
      return res.status(400).send({
        success: false,
        message: "Only requested bookings can be cancelled",
      });
    }

    const result = await bookingsCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: { status: "cancelled", cancelledAt: new Date() } }
    );

    res.status(200).send({
      success: true,
      message: "Booking cancelled successfully",
      deletedCount: result.matchedCount,
    });

  } catch (error) {
    console.error(error);

    res.status(500).send({
      success: false,
      message: error.message,
    });
  }
});

// Get Services Waiting for Re-Approval
app.get("/pending-service-updates", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const result = await servicesCollection
      .find({ hasPendingUpdate: true })
      .sort({ updatedAt: -1 })
      .toArray();

    res.send(result);
  } catch (error) {
    res.status(500).send({
      success: false,
      message: "Failed to get pending service updates",
    });
  }
});

// Admin Review Technician Service Updates
app.patch("/service-update-review/:id", verifyToken, verifyAdmin, async (req, res) => {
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
      await servicesCollection.updateOne(
        { _id: new ObjectId(id) },
        {
          $set: {
            ...service.pendingUpdates,
            hasPendingUpdate: false,
            approvalStatus: "accepted",
            updatedAt: new Date(),
          },
          $unset: {
            pendingUpdates: "",
          },
        }
      );
    } else {
      await servicesCollection.updateOne(
        { _id: new ObjectId(id) },
        {
          $set: {
            hasPendingUpdate: false,
          },
          $unset: {
            pendingUpdates: "",
          },
        }
      );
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
});

// stripe

// app.post('/create-checkout-session',async(req,res)=>{
//   const {bookingId}=req.body
//   const bookings= await bookingsCollection.findOne({_id:bookingId})
//   if(!booking){
//     throw new Error('service not found')
//   }
//   const booking={
//     bookingId:payload.bookingId,
//     userEmail:payload.userEmail,
//     status:'panging',
//     createdAt:new Date()
//   }
//   const result=await bookingsCollection.insertOne(booking)
//   res.send()
// })

app.post("/create-checkout-session", verifyToken, verifyCustomer, async (req, res) => {
  try {
    const { bookingId } = req.body;

    // Check booking ID
    if (!bookingId) {
      return res.status(400).send({
        message: "Booking ID is required",
      });
    }

    // Validate booking ID
    if (!ObjectId.isValid(bookingId)) {
      return res.status(400).send({
        message: "Invalid booking ID",
      });
    }

    // Find booking
    const bookingData = await bookingsCollection.findOne({
      _id: new ObjectId(bookingId),
    });

    if (!bookingData) {
      return res.status(404).send({
        message: "Booking not found",
      });
    }

    // Only the customer who owns the booking can initiate payment
    if (bookingData.customerEmail !== req.user.email) {
      return res.status(403).send({
        message: "Forbidden. You can only pay for your own bookings.",
      });
    }

    // Check booking status
    if (bookingData.status !== "completed") {
      return res.status(400).send({
        message: "Only completed bookings can be paid",
      });
    }

    // Check payment status
    if (bookingData.paymentStatus === "paid") {
      return res.status(400).send({
        message: "This booking has already been paid",
      });
    }

    // Payment allowed only when status === "completed" and paymentStatus === "unpaid"
    if (bookingData.paymentStatus !== "unpaid") {
      return res.status(400).send({
        message: "Payment is only allowed for unpaid bookings.",
      });
    }

    // Validate final amount (from DB, never trust frontend)
    if (
      typeof bookingData.finalAmount !== "number" ||
      !Number.isFinite(bookingData.finalAmount) ||
      bookingData.finalAmount <= 0
    ) {
      return res.status(400).send({
        message: "Invalid booking amount",
      });
    }

    // Convert amount into cents
    const stripeAmount = Math.round(bookingData.finalAmount * 100);

    const clientUrl = (
      process.env.CLIENT_URL || "http://localhost:3000"
    ).replace(/\/$/, "");

    // Create Stripe Checkout Session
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
              name: bookingData.serviceTitle,
            },

            unit_amount: stripeAmount,
          },

          quantity: 1,
        },
      ],

      success_url: `${clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,

      cancel_url: `${clientUrl}/payment/cancel`,
    });

    console.log("Stripe Checkout URL:", session.url);
    console.log("Stripe Session ID:", session.id);

    return res.send({
      url: session.url,
    });
  } catch (error) {
    console.error("Payment error:", error);

    return res.status(500).send({
      message: "Failed to create checkout session",
    });
  }
});

app.get("/verify-session", async (req, res) => {
  try {
    const { session_id } = req.query;

    if (!session_id) {
      return res.status(400).send({
        success: false,
        message: "Session ID is required",
      });
    }

    // Retrieve Stripe session
    const session = await stripe.checkout.sessions.retrieve(
      session_id
    );

    // Check payment status
    if (session.payment_status !== "paid") {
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

    // Find booking
    const booking = await bookingsCollection.findOne({
      _id: new ObjectId(bookingId),
    });

    if (!booking) {
      return res.status(404).send({
        success: false,
        message: "Booking not found",
      });
    }

    // Ensure payment is fulfilled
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
        paymentMethod: session.payment_method_types?.join(", ") || "Stripe",
      },
    });
  } catch (error) {
    console.error("Verify Payment Error:", error);

    return res.status(500).send({
      success: false,
      message: "Payment verification failed",
    });
  }
});

// Admin Payments API
app.get("/admin/payments", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const result = await bookingsCollection
      .find({ paymentStatus: "paid" })
      .sort({ paidAt: -1 })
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
});



app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});

export default app