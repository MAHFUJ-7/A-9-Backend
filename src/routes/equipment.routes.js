import { Router } from "express";
import { asyncHandler } from "../utils/asyncHandler.js";
import { collections } from "../config/db.js";
import { verifyToken } from "../middlewares/verifyToken.js";
import { verifyAdmin, verifyOwner } from "../middlewares/verifyRole.js";
import { optionalToken } from "../middlewares/optionalToken.js";
import { toObjectId } from "../utils/objectId.js";
import { serializeDoc } from "../utils/serialize.js";

const router = Router();

function buildEquipmentQuery(query) {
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
    filter.$or = [
      { name: { $regex: search, $options: "i" } },
      { category: { $regex: search, $options: "i" } },
      { location: { $regex: search, $options: "i" } },
    ];
  }
  return filter;
}

function buildSort(sort) {
  if (sort === "price_asc") return { price: 1, createdAt: -1 };
  if (sort === "price_desc") return { price: -1, createdAt: -1 };
  return { createdAt: -1 };
}

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const { equipment } = collections();
    const filter = buildEquipmentQuery(req.query);
    if (!filter.status) filter.status = "approved";

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 12));
    const skip = (page - 1) * limit;
    const sort = buildSort(req.query.sort);

    const [items, total] = await Promise.all([
      equipment.find(filter).sort(sort).skip(skip).limit(limit).toArray(),
      equipment.countDocuments(filter),
    ]);

    res.json({
      items: items.map(serializeDoc),
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  }),
);

router.get(
  "/featured",
  asyncHandler(async (req, res) => {
    const limit = Math.min(12, Math.max(1, parseInt(req.query.limit, 10) || 6));
    const { equipment } = collections();
    const items = await equipment
      .find({ status: "approved" })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    res.json(items.map(serializeDoc));
  }),
);

router.get(
  "/categories",
  asyncHandler(async (_req, res) => {
    const { equipment } = collections();
    const items = await equipment
      .aggregate([
        { $match: { status: "approved" } },
        {
          $group: {
            _id: "$category",
            count: { $sum: 1 },
            minPrice: { $min: "$price" },
          },
        },
        { $sort: { count: -1 } },
      ])
      .toArray();
    res.json(items.map((item) => ({ category: item._id, count: item.count, minPrice: item.minPrice })));
  }),
);

router.get(
  "/mine",
  verifyToken,
  verifyOwner,
  asyncHandler(async (req, res) => {
    const { equipment } = collections();
    const items = await equipment
      .find({ ownerEmail: req.user.email.toLowerCase() })
      .sort({ createdAt: -1 })
      .toArray();
    res.json(items.map(serializeDoc));
  }),
);

router.get(
  "/admin/all",
  verifyToken,
  verifyAdmin,
  asyncHandler(async (_req, res) => {
    const { equipment } = collections();
    const items = await equipment.find().sort({ createdAt: -1 }).toArray();
    res.json(items.map(serializeDoc));
  }),
);

router.get(
  "/:id",
  optionalToken,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid equipment id" });
    const { equipment } = collections();
    const item = await equipment.findOne({ _id: id });
    if (!item) return res.status(404).json({ message: "Equipment not found" });

    const isOwner = req.user?.email && item.ownerEmail === req.user.email.toLowerCase();
    const isAdmin = req.user?.role === "admin";
    if (item.status !== "approved" && !isOwner && !isAdmin) {
      return res.status(404).json({ message: "Equipment not found" });
    }
    res.json(serializeDoc(item));
  }),
);

router.post(
  "/",
  verifyToken,
  verifyOwner,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const required = ["name", "description", "category", "location", "price", "rentalType", "quantity", "condition", "brand", "model", "image", "terms"];
    for (const field of required) {
      if (body[field] === undefined || body[field] === null || String(body[field]).trim() === "") {
        return res.status(400).json({ message: `${field} is required` });
      }
    }

    const price = Number(body.price);
    const quantity = Number(body.quantity);
    if (Number.isNaN(price) || price < 0) return res.status(400).json({ message: "Invalid price" });
    if (!Number.isInteger(quantity) || quantity < 0) return res.status(400).json({ message: "Invalid quantity" });

    const doc = {
      name: String(body.name).trim(),
      description: String(body.description).trim(),
      category: String(body.category).trim(),
      location: String(body.location).trim(),
      price,
      rentalType: String(body.rentalType).trim(),
      quantity,
      condition: String(body.condition).trim(),
      brand: String(body.brand).trim(),
      model: String(body.model).trim(),
      image: String(body.image).trim(),
      terms: String(body.terms).trim(),
      status: "pending",
      ownerEmail: req.user.email.toLowerCase(),
      ownerName: req.user.name || body.ownerName || "",
      ownerImage: body.ownerImage || "",
      ownerId: body.ownerId || null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const { equipment } = collections();
    const result = await equipment.insertOne(doc);
    res.status(201).json(serializeDoc({ _id: result.insertedId, ...doc }));
  }),
);

router.patch(
  "/:id",
  verifyToken,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid equipment id" });
    const { equipment } = collections();
    const existing = await equipment.findOne({ _id: id });
    if (!existing) return res.status(404).json({ message: "Equipment not found" });

    const isAdmin = req.user.role === "admin";
    const isOwner = existing.ownerEmail === req.user.email.toLowerCase();
    if (!isAdmin && !isOwner) return res.status(403).json({ message: "Forbidden" });

    const body = req.body || {};
    const updates = { updatedAt: new Date() };
    const allowed = ["name", "description", "category", "location", "price", "rentalType", "quantity", "condition", "brand", "model", "image", "terms"];
    for (const field of allowed) {
      if (body[field] !== undefined) updates[field] = body[field];
    }

    if (updates.price !== undefined) {
      updates.price = Number(updates.price);
      if (!Number.isFinite(updates.price) || updates.price < 0) {
        return res.status(400).json({ message: "Price must be a positive number" });
      }
    }
    if (updates.quantity !== undefined) {
      updates.quantity = Number(updates.quantity);
      if (!Number.isInteger(updates.quantity) || updates.quantity < 0) {
        return res.status(400).json({ message: "Quantity must be a whole number" });
      }
    }
    if (updates.rentalType !== undefined && !["daily", "weekly", "monthly"].includes(updates.rentalType)) {
      return res.status(400).json({ message: "Invalid rental type" });
    }

    if (isAdmin && body.status && ["pending", "approved", "rejected"].includes(body.status)) {
      updates.status = body.status;
    }
    if (!isAdmin && isOwner && existing.status === "rejected") {
      updates.status = "pending";
    }

    const result = await equipment.findOneAndUpdate(
      { _id: id },
      { $set: updates },
      { returnDocument: "after" },
    );
    res.json(serializeDoc(result));
  }),
);

router.patch(
  "/:id/status",
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid equipment id" });
    const { status } = req.body || {};
    if (!["pending", "approved", "rejected"].includes(status)) {
      return res.status(400).json({ message: "Invalid status" });
    }
    const { equipment } = collections();
    const result = await equipment.findOneAndUpdate(
      { _id: id },
      { $set: { status, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    if (!result) return res.status(404).json({ message: "Equipment not found" });
    res.json(serializeDoc(result));
  }),
);

router.delete(
  "/:id",
  verifyToken,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid equipment id" });
    const { equipment } = collections();
    const existing = await equipment.findOne({ _id: id });
    if (!existing) return res.status(404).json({ message: "Equipment not found" });
    const isAdmin = req.user.role === "admin";
    const isOwner = existing.ownerEmail === req.user.email.toLowerCase();
    if (!isAdmin && !isOwner) return res.status(403).json({ message: "Forbidden" });
    await equipment.deleteOne({ _id: id });
    res.json({ ok: true });
  }),
);

export default router;
