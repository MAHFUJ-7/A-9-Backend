import { Router } from "express";
import { asyncHandler } from "../utils/asyncHandler.js";
import { collections } from "../config/db.js";
import { verifyToken } from "../middlewares/verifyToken.js";
import { verifyAdmin, verifyOwner } from "../middlewares/verifyRole.js";

const router = Router();

router.get(
  "/admin",
  verifyToken,
  verifyAdmin,
  asyncHandler(async (_req, res) => {
    const { users, equipment, bookings, payments } = collections();

    const [totalUsers, totalEquipment, totalBookings, pendingApprovals, completedRentals, revenueAgg, monthlyBookings] =
      await Promise.all([
        users.countDocuments(),
        equipment.countDocuments(),
        bookings.countDocuments(),
        equipment.countDocuments({ status: "pending" }),
        bookings.countDocuments({ bookingStatus: "completed" }),
        payments.aggregate([{ $match: { status: "paid" } }, { $group: { _id: null, total: { $sum: "$amount" } } }]).toArray(),
        bookings
          .aggregate([
            {
              $group: {
                _id: { year: { $year: "$createdAt" }, month: { $month: "$createdAt" } },
                count: { $sum: 1 },
                revenue: { $sum: "$totalAmount" },
              },
            },
            { $sort: { "_id.year": 1, "_id.month": 1 } },
            { $limit: 12 },
          ])
          .toArray(),
      ]);

    res.json({
      totalUsers,
      totalEquipment,
      totalBookings,
      pendingApprovals,
      completedRentals,
      totalRevenue: revenueAgg[0]?.total || 0,
      monthlyBookings: monthlyBookings.map((m) => ({
        month: `${m._id.year}-${String(m._id.month).padStart(2, "0")}`,
        bookings: m.count,
        revenue: m.revenue,
      })),
    });
  }),
);

router.get(
  "/owner",
  verifyToken,
  verifyOwner,
  asyncHandler(async (req, res) => {
    const email = req.user.email.toLowerCase();
    const { equipment, bookings, payments } = collections();

    const [totalListedEquipment, completedRentals, earningsAgg, monthlyEarnings] = await Promise.all([
      equipment.countDocuments({ ownerEmail: email }),
      bookings.countDocuments({ ownerEmail: email, bookingStatus: { $in: ["confirmed", "completed"] } }),
      payments.aggregate([{ $match: { ownerEmail: email, status: "paid" } }, { $group: { _id: null, total: { $sum: "$amount" } } }]).toArray(),
      payments
        .aggregate([
          { $match: { ownerEmail: email, status: "paid" } },
          {
            $group: {
              _id: { year: { $year: "$createdAt" }, month: { $month: "$createdAt" } },
              earnings: { $sum: "$amount" },
              bookings: { $sum: 1 },
            },
          },
          { $sort: { "_id.year": 1, "_id.month": 1 } },
          { $limit: 12 },
        ])
        .toArray(),
    ]);

    res.json({
      totalListedEquipment,
      completedRentals,
      totalEarnings: earningsAgg[0]?.total || 0,
      monthlyEarnings: monthlyEarnings.map((m) => ({
        month: `${m._id.year}-${String(m._id.month).padStart(2, "0")}`,
        earnings: m.earnings,
        bookings: m.bookings,
      })),
    });
  }),
);

export default router;
