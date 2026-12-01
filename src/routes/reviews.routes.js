import { Router } from "express";
import { asyncHandler } from "../utils/asyncHandler.js";
import { collections } from "../config/db.js";
import { serializeDoc } from "../utils/serialize.js";

const router = Router();

const defaultReviews = [
  {
    name: "Ayesha Rahman",
    role: "Event Planner",
    rating: 5,
    comment: "Booked a camera kit for a wedding shoot. The process was smooth, pricing was clear, and pickup was right on time.",
    avatar: "https://i.pravatar.cc/150?img=47",
  },
  {
    name: "Tanvir Hossain",
    role: "Construction Contractor",
    rating: 5,
    comment: "Found an excavator nearby within minutes. Verified owner, fair daily rate, and the booking flow felt trustworthy.",
    avatar: "https://i.pravatar.cc/150?img=12",
  },
  {
    name: "Nusrat Jahan",
    role: "Small Farm Owner",
    rating: 4,
    comment: "Rented irrigation equipment for the season. Loved the transparent terms and the dashboard made tracking easy.",
    avatar: "https://i.pravatar.cc/150?img=32",
  },
  {
    name: "Imran Kabir",
    role: "Production Manager",
    rating: 5,
    comment: "The platform saved us from buying expensive gear. Secure payment and responsive owners made it a great experience.",
    avatar: "https://i.pravatar.cc/150?img=68",
  },
];

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const { reviews } = collections();
    const count = await reviews.countDocuments();
    if (count === 0) {
      await reviews.insertMany(defaultReviews.map((r) => ({ ...r, createdAt: new Date() })));
    }
    const items = await reviews.find().sort({ createdAt: -1 }).limit(8).toArray();
    res.json(items.map(serializeDoc));
  }),
);

export default router;
