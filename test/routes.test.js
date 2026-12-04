import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import app from "../index.js";

/** The whole API lives in index.js, so slice between two route markers. */
const source = readFileSync(new URL("../index.js", import.meta.url), "utf8");

function routeBlock(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start !== -1, `route marker not found: ${startMarker}`);
  const end = endMarker ? source.indexOf(endMarker, start + 1) : source.length;
  return source.slice(start, end === -1 ? source.length : end);
}

/** Collects the registered "METHOD /path" pairs from Express' router stack. */
function registeredRoutes() {
  const router = app.router ?? app._router;
  const routes = [];
  for (const layer of router?.stack ?? []) {
    if (layer.route) {
      for (const method of Object.keys(layer.route.methods)) {
        routes.push(`${method.toUpperCase()} ${layer.route.path}`);
      }
    }
  }
  return routes;
}

test("every documented endpoint is registered", () => {
  const routes = registeredRoutes();
  const expected = [
    "GET /",
    "GET /health",
    "GET /api/auth/me",
    "GET /api/users/me",
    "PATCH /api/users/me",
    "PATCH /api/users/me/become-owner",
    "GET /api/users",
    "PATCH /api/users/:id/role",
    "DELETE /api/users/:id",
    "GET /api/equipment",
    "GET /api/equipment/featured",
    "GET /api/equipment/categories",
    "GET /api/equipment/mine",
    "GET /api/equipment/admin/all",
    "GET /api/equipment/:id",
    "POST /api/equipment",
    "PATCH /api/equipment/:id",
    "PATCH /api/equipment/:id/status",
    "DELETE /api/equipment/:id",
    "GET /api/favorites",
    "POST /api/favorites",
    "DELETE /api/favorites/:equipmentId",
    "GET /api/bookings/my",
    "GET /api/bookings/owner",
    "GET /api/bookings/admin/all",
    "GET /api/bookings/:id",
    "PATCH /api/bookings/:id/status",
    "DELETE /api/bookings/:id",
    "POST /api/payments/create-checkout-session",
    "POST /api/payments/confirm",
    "GET /api/reviews",
    "GET /api/reviews/equipment/:equipmentId",
    "POST /api/reviews",
    "GET /api/analytics/admin",
    "GET /api/analytics/owner",
  ];

  for (const route of expected) {
    assert.ok(routes.includes(route), `missing route: ${route}`);
  }
});

test("specific paths are registered before the catch-all id route", () => {
  const routes = registeredRoutes();
  const featured = routes.indexOf("GET /api/equipment/featured");
  const byId = routes.indexOf("GET /api/equipment/:id");
  assert.ok(featured !== -1 && byId !== -1);
  assert.ok(featured < byId, "/featured must be declared before /:id");
});

test("public review list never writes to the database", () => {
  const body = routeBlock("app.get(\n  '/api/reviews',", "app.post(\n  '/api/reviews',");
  for (const write of ["insertMany", "insertOne", "updateOne", "deleteOne"]) {
    assert.equal(body.includes(write), false, `a GET handler must not call ${write}`);
  }
});

test("checkout validates input before touching Stripe", () => {
  const body = routeBlock(
    "'/api/payments/create-checkout-session'",
    "'/api/payments/confirm'",
  );

  const validation = body.indexOf("End date must be after start date");
  const stripe = body.indexOf("getStripe()");

  assert.ok(validation !== -1, "date validation should exist");
  assert.ok(stripe !== -1, "stripe should be created");
  assert.ok(
    validation < stripe,
    "input must be validated before Stripe is initialised so bad requests cannot 500",
  );
});

test("missing stripe credentials surface as 503, not 500", () => {
  const body = routeBlock("function getStripe", "function daysBetween");
  assert.ok(body.includes("503"), "getStripe should set a 503 status");
  assert.equal(
    body.includes("STRIPE_SECRET_KEY is not configured"),
    false,
    "internal variable names should not leak to clients",
  );
});

test("the webhook is registered before the JSON body parser", () => {
  const webhook = source.indexOf("'/api/payments/webhook'");
  const json = source.indexOf("app.use(express.json(");
  assert.ok(webhook !== -1 && json !== -1);
  assert.ok(webhook < json, "raw body must be mounted before express.json()");
});
