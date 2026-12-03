import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (relative) =>
  readFileSync(new URL(`../src/${relative}`, import.meta.url), "utf8");

test("public review list never writes to the database", () => {
  const source = read("routes/reviews.routes.js");
  const start = source.indexOf('router.get(\n  "/",');
  assert.ok(start !== -1, "public reviews route should exist");
  const body = source.slice(start, source.indexOf("router.post(", start));
  for (const write of ["insertMany", "insertOne", "updateOne", "deleteOne"]) {
    assert.equal(
      body.includes(write),
      false,
      `a GET handler must not call ${write}`,
    );
  }
});

test("checkout validates input before touching Stripe", () => {
  const source = read("routes/payments.routes.js");
  const start = source.indexOf('"/create-checkout-session"');
  const body = source.slice(start, source.indexOf('router.post(\n  "/confirm"', start));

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
  const source = read("routes/payments.routes.js");
  const start = source.indexOf("function getStripe");
  const body = source.slice(start, start + 320);
  assert.ok(body.includes("503"), "getStripe should set a 503 status");
  assert.equal(
    body.includes("STRIPE_SECRET_KEY is not configured"),
    false,
    "internal variable names should not leak to clients",
  );
});
