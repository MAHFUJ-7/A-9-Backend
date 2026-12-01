import { Router } from "express";
import { asyncHandler } from "../utils/asyncHandler.js";
import { collections } from "../config/db.js";
import { verifyToken } from "../middlewares/verifyToken.js";
import { verifyAdmin } from "../middlewares/verifyRole.js";
import { toObjectId } from "../utils/objectId.js";
import { serializeDoc } from "../utils/serialize.js";
import { buildUserQuery } from "../utils/userQuery.js";

const router = Router();

router.get(
  "/me",
  verifyToken,
  asyncHandler(async (req, res) => {
    const { users } = collections();
    const user = await users.findOne({ email: req.user.email.toLowerCase() });
    if (!user) return res.status(404).json({ message: "User not found" });
    res.json(serializeDoc(user));
  }),
);

router.patch(
  "/me",
  verifyToken,
  asyncHandler(async (req, res) => {
    const { name, image, phone, address } = req.body || {};
    const updates = { updatedAt: new Date() };
    if (name !== undefined) updates.name = String(name).trim();
    if (image !== undefined) updates.image = String(image).trim();
    if (phone !== undefined) updates.phone = String(phone).trim();
    if (address !== undefined) updates.address = String(address).trim();

    const { users } = collections();
    const result = await users.findOneAndUpdate(
      { email: req.user.email.toLowerCase() },
      { $set: updates },
      { returnDocument: "after" },
    );
    res.json(serializeDoc(result));
  }),
);

router.patch(
  "/me/become-owner",
  verifyToken,
  asyncHandler(async (req, res) => {
    const { users } = collections();
    const user = await users.findOne({ email: req.user.email.toLowerCase() });
    if (!user) return res.status(404).json({ message: "User not found" });
    if (user.role === "owner" || user.role === "admin") {
      return res.json(serializeDoc(user));
    }

    const result = await users.findOneAndUpdate(
      { _id: user._id },
      { $set: { role: "owner", updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    res.json(serializeDoc(result));
  }),
);

router.get(
  "/",
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const { users } = collections();
    const filter = buildUserQuery(req.query);
    const list = await users.find(filter).sort({ createdAt: -1 }).toArray();
    res.json(list.map(serializeDoc));
  }),
);

router.patch(
  "/:id/role",
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid user id" });
    const { role } = req.body || {};
    if (!["customer", "owner", "admin"].includes(role)) {
      return res.status(400).json({ message: "Invalid role" });
    }

    const { users } = collections();
    const target = await users.findOne({ _id: id });
    if (!target) return res.status(404).json({ message: "User not found" });
    if (target.email === req.user.email && role !== "admin") {
      return res.status(400).json({ message: "You cannot demote your own admin account" });
    }

    const result = await users.findOneAndUpdate(
      { _id: id },
      { $set: { role, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    res.json(serializeDoc(result));
  }),
);

router.delete(
  "/:id",
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid user id" });

    const { users } = collections();
    const target = await users.findOne({ _id: id });
    if (!target) return res.status(404).json({ message: "User not found" });
    if (target.email === req.user.email) {
      return res.status(400).json({ message: "You cannot delete your own account" });
    }
    if (target.role === "admin") {
      return res.status(400).json({ message: "Admin accounts must be demoted before deletion" });
    }

    await users.deleteOne({ _id: id });
    res.json({ ok: true });
  }),
);

export default router;
