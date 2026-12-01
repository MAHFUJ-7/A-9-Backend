/**
 * Builds the Mongo filter for the admin user list. Kept standalone so the
 * search/role rules can be unit tested without spinning up Express.
 */
import { escapeRegex } from "./escapeRegex.js";

export function buildUserQuery(query = {}) {
  const filter = {};

  const role = String(query.role || "").trim();
  if (["customer", "owner", "admin"].includes(role)) filter.role = role;

  const search = String(query.search || "").trim();
  if (search) {
    const safe = escapeRegex(search);
    filter.$or = [
      { name: { $regex: safe, $options: "i" } },
      { email: { $regex: safe, $options: "i" } },
      { role: { $regex: safe, $options: "i" } },
    ];
  }

  return filter;
}
