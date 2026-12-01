/**
 * Builds the Mongo filter/sort used by the public catalogue. Kept in a plain
 * module (no Express) so the query rules can be unit tested.
 */
import { escapeRegex } from "./escapeRegex.js";

export const SORT_OPTIONS = {
  newest: { createdAt: -1 },
  price_asc: { price: 1, createdAt: -1 },
  price_desc: { price: -1, createdAt: -1 },
  name_asc: { name: 1 },
  name_desc: { name: -1 },
};

export function buildEquipmentQuery(query = {}) {
  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.category) filter.category = query.category;
  if (query.rentalType) filter.rentalType = query.rentalType;
  if (query.ownerEmail) filter.ownerEmail = String(query.ownerEmail).toLowerCase();

  if (query.availability === "available") filter.quantity = { $gt: 0 };
  if (query.availability === "unavailable") filter.quantity = { $lte: 0 };

  const minPrice = Number(query.minPrice);
  const maxPrice = Number(query.maxPrice);
  if (!Number.isNaN(minPrice) || !Number.isNaN(maxPrice)) {
    filter.price = {};
    if (!Number.isNaN(minPrice)) filter.price.$gte = minPrice;
    if (!Number.isNaN(maxPrice)) filter.price.$lte = maxPrice;
  }

  const search = String(query.search || "").trim();
  if (search) {
    const safe = escapeRegex(search);
    filter.$or = [
      { name: { $regex: safe, $options: "i" } },
      { category: { $regex: safe, $options: "i" } },
      { location: { $regex: safe, $options: "i" } },
    ];
  }
  return filter;
}

export function buildSort(sort) {
  return SORT_OPTIONS[sort] || SORT_OPTIONS.newest;
}
