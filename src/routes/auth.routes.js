import { Router } from "express";
import { asyncHandler } from "../utils/asyncHandler.js";
import { collections } from "../config/db.js";
import { verifyToken } from "../middlewares/verifyToken.js";
import { serializeDoc } from "../utils/serialize.js";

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

export default router;
