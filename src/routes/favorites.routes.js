import { Router } from "express";
import { asyncHandler } from "../utils/asyncHandler.js";
import { collections } from "../config/db.js";
import { verifyToken } from "../middlewares/verifyToken.js";
import { verifyRenter } from "../middlewares/verifyRole.js";
import { toObjectId } from "../utils/objectId.js";
import { serializeDoc } from "../utils/serialize.js";

const router = Router();

router.get(
  "/",
  verifyToken,
  verifyRenter,
  asyncHandler(async (req, res) => {
    const { favorites, equipment } = collections();
    const favs = await favorites
      .find({ userEmail: req.user.email.toLowerCase() })
      .sort({ createdAt: -1 })
      .toArray();

    const ids = favs.map((f) => toObjectId(f.equipmentId)).filter(Boolean);
    const items = ids.length
      ? await equipment.find({ _id: { $in: ids } }).toArray()
      : [];
    const byId = new Map(items.map((item) => [item._id.toString(), item]));

    const result = favs.map((fav) => ({
      id: fav._id.toString(),
      equipmentId: fav.equipmentId,
      createdAt: fav.createdAt,
      equipment: byId.get(fav.equipmentId) ? serializeDoc(byId.get(fav.equipmentId)) : null,
    }));

    res.json(result.filter((r) => r.equipment));
  }),
);

router.post(
  "/",
  verifyToken,
  verifyRenter,
  asyncHandler(async (req, res) => {
    const { equipmentId } = req.body || {};
    const oid = toObjectId(equipmentId);
    if (!oid) return res.status(400).json({ message: "Invalid equipment id" });

    const { equipment, favorites } = collections();
    const item = await equipment.findOne({ _id: oid, status: "approved" });
    if (!item) return res.status(404).json({ message: "Equipment not found" });

    const doc = {
      userEmail: req.user.email.toLowerCase(),
      equipmentId: oid.toString(),
      createdAt: new Date(),
    };

    try {
      await favorites.insertOne(doc);
    } catch (err) {
      if (err.code === 11000) {
        return res.json({ ok: true, message: "Already in favorites" });
      }
      throw err;
    }
    res.status(201).json({ ok: true });
  }),
);

router.delete(
  "/:equipmentId",
  verifyToken,
  verifyRenter,
  asyncHandler(async (req, res) => {
    const { favorites } = collections();
    await favorites.deleteOne({
      userEmail: req.user.email.toLowerCase(),
      equipmentId: String(req.params.equipmentId),
    });
    res.json({ ok: true });
  }),
);

export default router;
