import { randomUUID } from "node:crypto";

/**
 * Adds a request id, exposes it on the response and logs a compact line when
 * the response finishes. Kept dependency-free so the API has no extra runtime
 * requirements in production.
 */
export function requestLogger(req, res, next) {
  const startedAt = Date.now();
  req.id = req.headers["x-request-id"] || randomUUID();
  res.setHeader("X-Request-Id", req.id);

  res.on("finish", () => {
    if (process.env.NODE_ENV === "test") return;
    const duration = Date.now() - startedAt;
    console.log(
      `${req.method} ${req.originalUrl} ${res.statusCode} ${duration}ms request=${req.id}`,
    );
  });

  next();
}
