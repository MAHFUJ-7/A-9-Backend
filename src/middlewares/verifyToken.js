import jwt from "jsonwebtoken";
import { collections } from "../config/db.js";

/**
 * Verifies the bearer token issued by the Next.js auth bridge and loads the
 * current user from MongoDB. Reading the role from the database means role
 * changes made by an admin take effect immediately instead of waiting for an
 * existing JWT to expire.
 */
export async function verifyToken(req, res, next) {
  const authHeader = req.headers.authorization || req.headers.Authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;

  if (!token) {
    return res.status(401).json({ message: "Unauthorized: token missing" });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET, {
      issuer: process.env.JWT_ISSUER || "rentforge:auth",
      audience: process.env.JWT_AUDIENCE || "rentforge:api",
    });
  } catch {
    return res.status(401).json({ message: "Unauthorized: invalid or expired token" });
  }

  const email = String(decoded.email || "").trim().toLowerCase();
  if (!email) {
    return res.status(401).json({ message: "Unauthorized: token has no identity" });
  }

  try {
    const { users } = collections();
    const user = await users.findOne({ email });
    if (!user) {
      return res.status(401).json({ message: "Unauthorized: account not found" });
    }

    req.user = {
      uid: user.id || user._id?.toString(),
      email: user.email,
      name: user.name || "",
      image: user.image || "",
      role: user.role || "customer",
    };
    req.tokenPayload = decoded;
    next();
  } catch (error) {
    next(error);
  }
}
