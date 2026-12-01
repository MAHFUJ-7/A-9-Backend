import { Router } from "express";
import Stripe from "stripe";
import { asyncHandler } from "../utils/asyncHandler.js";
import { collections } from "../config/db.js";
import { verifyToken } from "../middlewares/verifyToken.js";
import { verifyRenter } from "../middlewares/verifyRole.js";
import { toObjectId } from "../utils/objectId.js";
import { serializeDoc } from "../utils/serialize.js";

const router = Router();

function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not configured");
  return new Stripe(key);
}

function daysBetween(start, end) {
  const s = new Date(start);
  const e = new Date(end);
  const ms = e.setHours(0, 0, 0, 0) - s.setHours(0, 0, 0, 0);
  const days = Math.ceil(ms / (1000 * 60 * 60 * 24));
  return days;
}

function rentalUnits(start, end, rentalType) {
  const days = daysBetween(start, end);
  if (days <= 0) return 0;
  if (rentalType === "weekly") return Math.ceil(days / 7);
  if (rentalType === "monthly") return Math.ceil(days / 30);
  return days; // daily
}

router.post(
  "/create-checkout-session",
  verifyToken,
  verifyRenter,
  asyncHandler(async (req, res) => {
    const stripe = getStripe();
    const { equipmentId, startDate, endDate, quantity, contactNumber, deliveryAddress, notes } = req.body || {};
    const oid = toObjectId(equipmentId);
    if (!oid) return res.status(400).json({ message: "Invalid equipment id" });

    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty < 1) return res.status(400).json({ message: "Invalid quantity" });
    if (!startDate || !endDate) return res.status(400).json({ message: "Start and end dates are required" });
    if (!contactNumber || !deliveryAddress) return res.status(400).json({ message: "Contact number and delivery address are required" });

    const { equipment, bookings } = collections();
    const item = await equipment.findOne({ _id: oid });
    if (!item) return res.status(404).json({ message: "Equipment not found" });
    if (item.status !== "approved") return res.status(400).json({ message: "Equipment is not approved for rent" });
    if (item.quantity < qty) return res.status(400).json({ message: "Requested quantity is not available" });

    const units = rentalUnits(startDate, endDate, item.rentalType);
    if (units <= 0) return res.status(400).json({ message: "End date must be after start date" });

    const totalAmount = Number((item.price * units * qty).toFixed(2));
    if (totalAmount <= 0) return res.status(400).json({ message: "Invalid total amount" });

    const bookingDoc = {
      equipmentId: oid.toString(),
      equipmentName: item.name,
      equipmentImage: item.image,
      category: item.category,
      ownerId: item.ownerId || null,
      ownerEmail: item.ownerEmail,
      ownerName: item.ownerName || "",
      customerId: req.user.uid || null,
      customerEmail: req.user.email.toLowerCase(),
      customerName: req.user.name || "",
      startDate: new Date(startDate),
      endDate: new Date(endDate),
      quantity: qty,
      contactNumber: String(contactNumber).trim(),
      deliveryAddress: String(deliveryAddress).trim(),
      notes: String(notes || "").trim(),
      rentalUnits: units,
      unitPrice: item.price,
      totalAmount,
      currency: "usd",
      paymentStatus: "unpaid",
      bookingStatus: "pending",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const insert = await bookings.insertOne(bookingDoc);
    const bookingId = insert.insertedId.toString();

    const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      line_items: [
        {
          price_data: {
            currency: "usd",
            product_data: {
              name: item.name,
              description: `${item.rentalType} rental • ${units} unit(s) • qty ${qty}`,
              images: item.image ? [item.image] : [],
            },
            unit_amount: Math.round(totalAmount * 100),
          },
          quantity: 1,
        },
      ],
      customer_email: req.user.email,
      metadata: {
        bookingId,
        equipmentId: oid.toString(),
        customerEmail: req.user.email.toLowerCase(),
      },
      success_url: `${clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}&booking_id=${bookingId}`,
      cancel_url: `${clientUrl}/equipment/${oid.toString()}?payment=cancelled`,
    });

    await bookings.updateOne(
      { _id: insert.insertedId },
      { $set: { stripeSessionId: session.id, updatedAt: new Date() } },
    );

    res.json({ url: session.url, sessionId: session.id, bookingId });
  }),
);

router.post(
  "/confirm",
  verifyToken,
  asyncHandler(async (req, res) => {
    const stripe = getStripe();
    const { sessionId } = req.body || {};
    if (!sessionId) return res.status(400).json({ message: "sessionId is required" });

    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.payment_status !== "paid") {
      return res.status(400).json({ message: "Payment not completed" });
    }

    const bookingId = session.metadata?.bookingId;
    const oid = toObjectId(bookingId);
    if (!oid) return res.status(400).json({ message: "Invalid booking reference" });

    const { bookings, payments, equipment } = collections();
    const booking = await bookings.findOne({ _id: oid });
    if (!booking) return res.status(404).json({ message: "Booking not found" });

    if (booking.customerEmail !== req.user.email.toLowerCase() && req.user.role !== "admin") {
      return res.status(403).json({ message: "Forbidden" });
    }

    if (booking.paymentStatus === "paid") {
      return res.json({ ok: true, booking: serializeDoc(booking), alreadyProcessed: true });
    }

    await bookings.updateOne(
      { _id: oid },
      {
        $set: {
          paymentStatus: "paid",
          bookingStatus: "confirmed",
          stripeSessionId: session.id,
          stripePaymentIntentId: session.payment_intent,
          updatedAt: new Date(),
        },
      },
    );

    await payments.updateOne(
      { stripeSessionId: session.id },
      {
        $set: {
          bookingId: oid.toString(),
          stripeSessionId: session.id,
          stripePaymentIntentId: session.payment_intent || null,
          customerEmail: booking.customerEmail,
          ownerEmail: booking.ownerEmail,
          equipmentId: booking.equipmentId,
          amount: booking.totalAmount,
          currency: booking.currency || "usd",
          status: "paid",
          createdAt: new Date(),
        },
      },
      { upsert: true },
    );

    await equipment.updateOne(
      { _id: toObjectId(booking.equipmentId), quantity: { $gte: booking.quantity } },
      { $inc: { quantity: -booking.quantity }, $set: { updatedAt: new Date() } },
    );

    const updated = await bookings.findOne({ _id: oid });
    res.json({ ok: true, booking: serializeDoc(updated) });
  }),
);

export default router;
