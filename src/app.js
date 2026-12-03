import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";

import authRoutes from "./routes/auth.routes.js";
import userRoutes from "./routes/users.routes.js";
import equipmentRoutes from "./routes/equipment.routes.js";
import bookingRoutes from "./routes/bookings.routes.js";
import favoriteRoutes from "./routes/favorites.routes.js";
import paymentRoutes, { stripeWebhook } from "./routes/payments.routes.js";
import reviewRoutes from "./routes/reviews.routes.js";
import analyticsRoutes from "./routes/analytics.routes.js";
import { notFound, errorHandler } from "./middlewares/error.js";
import { requestLogger } from "./middlewares/requestLogger.js";
import { connectDB, getDB } from "./config/db.js";

const app = express();

// Render/Railway/Fly and most reverse proxies terminate TLS and forward the
// client IP in X-Forwarded-For. Trusting the proxy keeps logged IPs and secure
// cookie decisions correct in production.
app.set("trust proxy", 1);

const allowedOrigins = (process.env.CLIENT_URL || "http://localhost:3000")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      // Same-origin, server-to-server and webhook calls arrive without an
      // Origin header, so they are always allowed. Unknown browser origins get
      // no CORS headers (the browser blocks the response) instead of a 500.
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
  }),
);

app.use(requestLogger);

app.post(
  "/api/payments/webhook",
  express.raw({ type: "application/json" }),
  stripeWebhook,
);

app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());

app.get("/", (_req, res) => {
  res.json({ ok: true, message: "Equipment Rental Platform API" });
});

app.get("/health", async (_req, res) => {
  try {
    await connectDB();
    await getDB().command({ ping: 1 });
    res.json({
      ok: true,
      database: "connected",
      uptime: Math.round(process.uptime()),
    });
  } catch {
    res.status(503).json({ ok: false, database: "unavailable" });
  }
});

app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/equipment", equipmentRoutes);
app.use("/api/bookings", bookingRoutes);
app.use("/api/favorites", favoriteRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/reviews", reviewRoutes);
app.use("/api/analytics", analyticsRoutes);

app.use(notFound);
app.use(errorHandler);

export default app;
