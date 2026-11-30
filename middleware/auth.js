import jwt from "jsonwebtoken";


export const verifyToken = (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).send({
      success: false,
      message: "Unauthorized! Please login first.",
    });
  }

  const token = authHeader.split(" ")[1];

  if (!token) {
    return res.status(401).send({
      success: false,
      message: "Unauthorized! Please login first.",
    });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ["HS256"],
    });

    if (
      typeof decoded === "string" ||
      !decoded.id ||
      !decoded.email ||
      !["admin", "customer", "technician"].includes(decoded.role)
    ) {
      return res.status(401).send({
        success: false,
        message: "Invalid token!",
      });
    }

    req.user = decoded;
    next();
  } catch (error) {
    return res.status(401).send({
      success: false,
      message: "Invalid or expired token!",
    });
  }
};
// ================= VERIFY CUSTOMER =================

export const verifyCustomer = (req, res, next) => {
  if (!req.user || req.user.role !== "customer") {
    return res.status(403).json({
      message: "Forbidden. Customer access only.",
    });
  }

  next();
};

// ================= VERIFY TECHNICIAN =================

export const verifyTechnician = (req, res, next) => {
  if (!req.user || req.user.role !== "technician") {
    return res.status(403).json({
      message: "Forbidden. Technician access only.",
    });
  }

  next();
};

// ================= VERIFY ADMIN =================

export const verifyAdmin = (req, res, next) => {
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({
      message: "Forbidden. Admin access only.",
    });
  }

  next();
};