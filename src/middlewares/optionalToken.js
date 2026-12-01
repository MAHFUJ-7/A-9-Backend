import jwt from "jsonwebtoken";
import { collections } from "../config/db.js";

/**
 * Best-effort authentication for endpoints that are public but show extra
 * information to signed-in owners/admins (for example an unapproved listing
 * preview). Invalid tokens are ignored instead of failing the request.
 */
export async function optionalToken(req, _res, next) {
  const authHeader = req.headers.authorization || req.headers.Authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token) return next();

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET, {
      issuer: process.env.JWT_ISSUER || "rentforge:auth",
      audience: process.env.JWT_AUDIENCE || "rentforge:api",
    });
    const email = String(decoded.email || "").trim().toLowerCase();
    if (!email) return next();

    const { users } = collections();
    const user = await users.findOne({ email });
    if (user) {
      req.user = {
        uid: user.id || user._id?.toString(),
        email: user.email,
        name: user.name || "",
        image: user.image || "",
        role: user.role || "customer",
      };
    }
    next();
  } catch {
    next();
  }
}
