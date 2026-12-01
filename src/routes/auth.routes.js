import { Router } from "express";
import jwt from "jsonwebtoken";
import { asyncHandler } from "../utils/asyncHandler.js";
import { collections } from "../config/db.js";
import { verifyToken } from "../middlewares/verifyToken.js";

const router = Router();

router.post(
  "/jwt",
  asyncHandler(async (req, res) => {
    const { email, name, image } = req.body || {};
    if (!email) return res.status(400).json({ message: "Email is required" });

    const { users } = collections();
    const existing = await users.findOne({ email: email.toLowerCase() });
    const role = existing?.role || "customer";

    if (!existing) {
      await users.insertOne({
        email: email.toLowerCase(),
        name: name || email.split("@")[0],
        image: image || "",
        role,
        phone: "",
        address: "",
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    } else {
      await users.updateOne(
        { email: email.toLowerCase() },
        {
          $set: {
            name: name || existing.name,
            image: image || existing.image,
            updatedAt: new Date(),
          },
        },
      );
    }

    const token = jwt.sign(
      { email: email.toLowerCase(), role, name: name || existing?.name || "" },
      process.env.JWT_SECRET,
      { expiresIn: "7d" },
    );

    res.json({ token, role });
  }),
);

router.get(
  "/me",
  verifyToken,
  asyncHandler(async (req, res) => {
    const { users } = collections();
    const user = await users.findOne({ email: req.user.email.toLowerCase() });
    if (!user) return res.status(404).json({ message: "User not found" });
    const { _id, ...rest } = user;
    res.json({ id: _id.toString(), ...rest });
  }),
);

export default router;
