import { Router } from "express";
import { asyncHandler } from "../utils/asyncHandler.js";
import { collections } from "../config/db.js";
import { verifyToken } from "../middlewares/verifyToken.js";
import { verifyAdmin, verifyOwner, verifyRenter } from "../middlewares/verifyRole.js";
import { toObjectId } from "../utils/objectId.js";
import { serializeDoc } from "../utils/serialize.js";

const router = Router();

router.get(
  "/my",
  verifyToken,
  verifyRenter,
  asyncHandler(async (req, res) => {
    const { bookings } = collections();
    const items = await bookings
      .find({ customerEmail: req.user.email.toLowerCase() })
      .sort({ createdAt: -1 })
      .toArray();
    res.json(items.map(serializeDoc));
  }),
);

router.get(
  "/owner",
  verifyToken,
  verifyOwner,
  asyncHandler(async (req, res) => {
    const { bookings } = collections();
    const items = await bookings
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
    const { bookings } = collections();
    const items = await bookings.find().sort({ createdAt: -1 }).toArray();
    res.json(items.map(serializeDoc));
  }),
);

router.get(
  "/:id",
  verifyToken,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid booking id" });
    const { bookings } = collections();
    const booking = await bookings.findOne({ _id: id });
    if (!booking) return res.status(404).json({ message: "Booking not found" });
    const isOwner = booking.ownerEmail === req.user.email.toLowerCase();
    const isCustomer = booking.customerEmail === req.user.email.toLowerCase();
    const isAdmin = req.user.role === "admin";
    if (!isOwner && !isCustomer && !isAdmin) return res.status(403).json({ message: "Forbidden" });
    res.json(serializeDoc(booking));
  }),
);

export default router;
