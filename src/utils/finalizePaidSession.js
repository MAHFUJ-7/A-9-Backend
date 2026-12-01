import { collections } from "../config/db.js";
import { toObjectId } from "./objectId.js";
import { serializeDoc } from "./serialize.js";

/**
 * Marks a booking as paid exactly once and writes the matching `payments`
 * record. Called from both the success-page confirmation and the Stripe
 * webhook, so the update is guarded against duplicate delivery.
 */
export async function finalizePaidSession(session) {
  if (!session?.id || session.payment_status !== "paid") {
    return { ok: false, reason: "Payment is not completed" };
  }

  const oid = toObjectId(session.metadata?.bookingId);
  if (!oid) return { ok: false, reason: "Invalid booking reference" };

  const { bookings, payments, equipment } = collections();
  const booking = await bookings.findOne({ _id: oid });
  if (!booking) return { ok: false, reason: "Booking not found" };

  if (booking.paymentStatus === "paid") {
    return { ok: true, booking: serializeDoc(booking), alreadyProcessed: true };
  }

  const updated = await bookings.findOneAndUpdate(
    { _id: oid, paymentStatus: { $ne: "paid" } },
    {
      $set: {
        paymentStatus: "paid",
        bookingStatus: "confirmed",
        stripeSessionId: session.id,
        stripePaymentIntentId: session.payment_intent || null,
        paidAt: new Date(),
        updatedAt: new Date(),
      },
    },
    { returnDocument: "after" },
  );

  if (!updated) {
    const existing = await bookings.findOne({ _id: oid });
    return { ok: true, booking: serializeDoc(existing), alreadyProcessed: true };
  }

  await payments.updateOne(
    { stripeSessionId: session.id },
    {
      $set: {
        bookingId: oid.toString(),
        stripeSessionId: session.id,
        stripePaymentIntentId: session.payment_intent || null,
        customerEmail: updated.customerEmail,
        ownerEmail: updated.ownerEmail,
        equipmentId: updated.equipmentId,
        equipmentName: updated.equipmentName,
        amount: updated.totalAmount,
        currency: updated.currency || "usd",
        status: "paid",
        paidAt: new Date(),
        updatedAt: new Date(),
      },
      $setOnInsert: { createdAt: new Date() },
    },
    { upsert: true },
  );

  await equipment.updateOne(
    { _id: toObjectId(updated.equipmentId), quantity: { $gte: updated.quantity } },
    { $inc: { quantity: -updated.quantity }, $set: { updatedAt: new Date() } },
  );

  return { ok: true, booking: serializeDoc(updated) };
}
