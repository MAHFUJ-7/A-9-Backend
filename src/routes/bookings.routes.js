import { Router } from "express";
import { asyncHandler } from "../utils/asyncHandler.js";
import { collections } from "../config/db.js";
import { verifyToken } from "../middlewares/verifyToken.js";
import { verifyAdmin, verifyOwner, verifyRenter } from "../middlewares/verifyRole.js";
import { toObjectId } from "../utils/objectId.js";
import { serializeDoc } from "../utils/serialize.js";

const router = Router();

const BOOKING_STATUSES = ["pending", "confirmed", "completed", "cancelled"];
const OWNER_TRANSITIONS = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["completed", "cancelled"],
  completed: [],
  cancelled: [],
};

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

router.patch(
  "/:id/status",
  verifyToken,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid booking id" });

    const { status } = req.body || {};
    if (!BOOKING_STATUSES.includes(status)) {
      return res.status(400).json({ message: "Invalid booking status" });
    }

    const { bookings } = collections();
    const booking = await bookings.findOne({ _id: id });
    if (!booking) return res.status(404).json({ message: "Booking not found" });

    const role = req.user.role;
    const isOwner = booking.ownerEmail === req.user.email.toLowerCase();
    const isCustomer = booking.customerEmail === req.user.email.toLowerCase();
    const current = booking.bookingStatus || "pending";

    if (role === "admin") {
      // Admins can moderate any booking.
    } else if (role === "owner" && isOwner) {
      const allowed = OWNER_TRANSITIONS[current] || [];
      if (!allowed.includes(status)) {
        return res
          .status(400)
          .json({ message: `An owner cannot move a ${current} booking to ${status}` });
      }
    } else if (role === "customer" && isCustomer) {
      if (status !== "cancelled" || current !== "pending") {
        return res.status(400).json({ message: "Customers can only cancel pending bookings" });
      }
    } else {
      return res.status(403).json({ message: "Forbidden" });
    }

    const result = await bookings.findOneAndUpdate(
      { _id: id },
      {
        $set: {
          bookingStatus: status,
          ...(status === "cancelled" ? { cancelledBy: role, cancelledAt: new Date() } : {}),
          ...(status === "completed" ? { completedAt: new Date() } : {}),
          updatedAt: new Date(),
        },
      },
      { returnDocument: "after" },
    );

    // A paid booking already decremented stock. Return the units to the pool
    // when it is cancelled, guarded so repeated cancellations cannot overstock.
    if (status === "cancelled" && booking.paymentStatus === "paid" && !booking.stockRestored) {
      const { equipment } = collections();
      const equipmentId = toObjectId(booking.equipmentId);
      if (equipmentId) {
        await equipment.updateOne(
          { _id: equipmentId },
          { $inc: { quantity: booking.quantity }, $set: { updatedAt: new Date() } },
        );
      }
      await bookings.updateOne({ _id: id }, { $set: { stockRestored: true } });
    }

    res.json(serializeDoc(result));
  }),
);

router.delete(
  "/:id",
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid booking id" });
    const { bookings } = collections();
    const result = await bookings.deleteOne({ _id: id });
    if (!result.deletedCount) return res.status(404).json({ message: "Booking not found" });
    res.json({ ok: true });
  }),
);

export default router;
