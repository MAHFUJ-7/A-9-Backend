import { Router } from "express";
import Stripe from "stripe";
import { asyncHandler } from "../utils/asyncHandler.js";
import { collections } from "../config/db.js";
import { verifyToken } from "../middlewares/verifyToken.js";
import { verifyRenter } from "../middlewares/verifyRole.js";
import { toObjectId } from "../utils/objectId.js";
import { serializeDoc } from "../utils/serialize.js";
import { finalizePaidSession } from "../utils/finalizePaidSession.js";

const router = Router();

function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    const error = new Error("Payments are not configured on this server");
    error.status = 503;
    throw error;
  }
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
    const { equipmentId, startDate, endDate, quantity, contactNumber, deliveryAddress, notes } =
      req.body || {};
    const oid = toObjectId(equipmentId);
    if (!oid) return res.status(400).json({ message: "Invalid equipment id" });

    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty < 1) {
      return res.status(400).json({ message: "Quantity must be at least 1" });
    }
    if (!startDate || !endDate) {
      return res.status(400).json({ message: "Start and end dates are required" });
    }
    if (!contactNumber || !deliveryAddress) {
      return res.status(400).json({ message: "Contact number and delivery address are required" });
    }

    const { equipment, bookings } = collections();
    const item = await equipment.findOne({ _id: oid });
    if (!item) return res.status(404).json({ message: "Equipment not found" });
    if (item.status !== "approved") {
      return res.status(400).json({ message: "Equipment is not approved for rent" });
    }
    if (item.quantity < qty) {
      return res.status(400).json({ message: "Requested quantity is not available" });
    }

    const units = rentalUnits(startDate, endDate, item.rentalType);
    if (units <= 0) {
      return res.status(400).json({ message: "End date must be after start date" });
    }

    // Validated before touching Stripe so a misconfigured key cannot turn a
    // user input error into a confusing 500.
    const stripe = getStripe();

    const totalAmount = Number((item.price * units * qty).toFixed(2));
    if (totalAmount <= 0) {
      return res.status(400).json({ message: "Invalid total amount" });
    }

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

    const clientUrl = (process.env.CLIENT_URL || "http://localhost:3000").split(",")[0].trim();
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
      cancel_url: `${clientUrl}/payment/cancelled?booking_id=${bookingId}`,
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

    const oid = toObjectId(session.metadata?.bookingId);
    if (!oid) return res.status(400).json({ message: "Invalid booking reference" });

    const { bookings } = collections();
    const booking = await bookings.findOne({ _id: oid });
    if (!booking) return res.status(404).json({ message: "Booking not found" });

    const isCustomer = booking.customerEmail === req.user.email.toLowerCase();
    if (!isCustomer && req.user.role !== "admin") {
      return res.status(403).json({ message: "Forbidden" });
    }

    const result = await finalizePaidSession(session);
    if (!result.ok) return res.status(400).json({ message: result.reason });
    res.json(result);
  }),
);

/**
 * Stripe webhook. Mounted in app.js before express.json() so the raw body is
 * available for signature verification.
 */
export async function stripeWebhook(req, res) {
  let event;
  try {
    const stripe = getStripe();
    const secret = process.env.STRIPE_WEBHOOK_SECRET;

    if (secret) {
      const signature = req.headers["stripe-signature"];
      event = stripe.webhooks.constructEvent(req.body, signature, secret);
    } else if (process.env.NODE_ENV !== "production") {
      event = JSON.parse(req.body.toString("utf8"));
    } else {
      return res.status(500).json({ message: "Stripe webhook secret is not configured" });
    }
  } catch (error) {
    return res.status(400).json({ message: `Webhook error: ${error.message}` });
  }

  try {
    if (
      event.type === "checkout.session.completed" ||
      event.type === "checkout.session.async_payment_succeeded"
    ) {
      const result = await finalizePaidSession(event.data.object);
      if (!result.ok) console.warn("Stripe webhook could not finalize booking:", result.reason);
    }
    res.json({ received: true });
  } catch (error) {
    console.error("Stripe webhook handling failed:", error);
    res.status(500).json({ message: "Webhook handler failed" });
  }
}

export default router;
