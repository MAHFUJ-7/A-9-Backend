import { Router } from "express";
import { asyncHandler } from "../utils/asyncHandler.js";
import { collections } from "../config/db.js";
import { verifyToken } from "../middlewares/verifyToken.js";
import { verifyRenter } from "../middlewares/verifyRole.js";
import { optionalToken } from "../middlewares/optionalToken.js";
import { toObjectId } from "../utils/objectId.js";
import { serializeDoc } from "../utils/serialize.js";

const router = Router();

router.get(
  "/equipment/:equipmentId",
  optionalToken,
  asyncHandler(async (req, res) => {
    const oid = toObjectId(req.params.equipmentId);
    if (!oid) return res.status(400).json({ message: "Invalid equipment id" });

    const { reviews, bookings } = collections();
    const email = req.user?.email?.toLowerCase();

    const items = await reviews
      .find({ equipmentId: oid.toString(), status: { $ne: "hidden" } })
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray();

    const average = items.length
      ? Number((items.reduce((sum, review) => sum + Number(review.rating || 0), 0) / items.length).toFixed(1))
      : 0;

    let canReview = false;
    if (email) {
      const already = items.some((review) => review.userEmail === email);
      if (!already) {
        const completed = await bookings.findOne({
          customerEmail: email,
          equipmentId: oid.toString(),
          bookingStatus: "completed",
        });
        canReview = Boolean(completed);
      }
    }

    res.json({
      items: items.map((review) => ({
        ...serializeDoc(review),
        isMine: Boolean(email && review.userEmail === email),
      })),
      average,
      total: items.length,
      canReview,
    });
  }),
);

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const { reviews } = collections();
    // Read-only: seeding belongs to `npm run seed`. A GET that writes would let
    // any anonymous visitor mutate the database and would race under load.
    const items = await reviews
      .find({ status: { $ne: "hidden" } })
      .sort({ createdAt: -1 })
      .limit(8)
      .toArray();
    res.json(items.map(serializeDoc));
  }),
);

router.post(
  "/",
  verifyToken,
  verifyRenter,
  asyncHandler(async (req, res) => {
    const { rating, comment, equipmentId } = req.body || {};
    const score = Number(rating);

    if (!Number.isInteger(score) || score < 1 || score > 5) {
      return res.status(400).json({ message: "Rating must be a whole number between 1 and 5" });
    }
    const text = String(comment || "").trim();
    if (text.length < 10) {
      return res.status(400).json({ message: "Please write at least 10 characters" });
    }
    if (text.length > 600) {
      return res.status(400).json({ message: "Reviews are limited to 600 characters" });
    }

    const { reviews, equipment, bookings } = collections();
    const doc = {
      name: req.user.name || "Verified renter",
      role: "Verified renter",
      rating: score,
      comment: text,
      avatar: req.user.image || "",
      userEmail: req.user.email.toLowerCase(),
      equipmentId: null,
      equipmentName: "",
      ownerEmail: "",
      status: "published",
      createdAt: new Date(),
    };

    if (equipmentId) {
      const oid = toObjectId(equipmentId);
      if (!oid) return res.status(400).json({ message: "Invalid equipment id" });

      const item = await equipment.findOne({ _id: oid });
      if (!item) return res.status(404).json({ message: "Equipment not found" });

      const rented = await bookings.findOne({
        customerEmail: req.user.email.toLowerCase(),
        equipmentId: oid.toString(),
        bookingStatus: "completed",
      });
      if (!rented) {
        return res.status(403).json({ message: "You can review equipment after a completed rental" });
      }

      const already = await reviews.findOne({
        userEmail: req.user.email.toLowerCase(),
        equipmentId: oid.toString(),
      });
      if (already) {
        return res.status(400).json({ message: "You already reviewed this equipment" });
      }

      doc.equipmentId = oid.toString();
      doc.equipmentName = item.name;
      doc.ownerEmail = item.ownerEmail || "";
      doc.bookingId = rented._id.toString();
    } else {
      // Site-wide feedback still has to come from a verified renter.
      const rentedAnywhere = await bookings.findOne({
        customerEmail: req.user.email.toLowerCase(),
        bookingStatus: "completed",
      });
      if (!rentedAnywhere) {
        return res.status(403).json({ message: "You can review after a completed rental" });
      }
      doc.bookingId = rentedAnywhere._id.toString();
    }

    let result;
    try {
      result = await reviews.insertOne(doc);
    } catch (error) {
      if (error?.code === 11000) {
        return res.status(400).json({ message: "You already reviewed this equipment" });
      }
      throw error;
    }
    res.status(201).json(serializeDoc({ _id: result.insertedId, ...doc }));
  }),
);

export default router;
