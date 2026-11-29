import jwt from "jsonwebtoken";

/**
 * verifyToken
 * Extracts JWT from Authorization header (Bearer format), verifies it using
 * JWT_SECRET, and attaches the decoded user payload to req.user.
 */
export const verifyToken = (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      message: "Access denied. No token provided.",
    });
  }

  const token = authHeader.split(" ")[1];

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (error) {
    return res.status(401).json({
      message: "Invalid or expired token.",
    });
  }
};

/**
 * verifyCustomer - allows only role customer
 */
export const verifyCustomer = (req, res, next) => {
  if (!req.user || req.user.role !== "customer") {
    return res.status(403).json({
      message: "Forbidden. Customer access only.",
    });
  }
  next();
};

/**
 * verifyTechnician - allows only role technician
 */
export const verifyTechnician = (req, res, next) => {
  if (!req.user || req.user.role !== "technician") {
    return res.status(403).json({
      message: "Forbidden. Technician access only.",
    });
  }
  next();
};

/**
 * verifyAdmin - allows only role admin
 */
export const verifyAdmin = (req, res, next) => {
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({
      message: "Forbidden. Admin access only.",
    });
  }
  next();
};
