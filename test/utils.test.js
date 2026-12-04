import test from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { toObjectId, serializeDoc, asyncHandler, rentalUnits } from "../index.js";

test("toObjectId accepts a valid 24-character id", () => {
  const id = new ObjectId();
  const parsed = toObjectId(id.toString());
  assert.ok(parsed instanceof ObjectId);
  assert.equal(parsed.toString(), id.toString());
});

test("toObjectId rejects malformed ids", () => {
  assert.equal(toObjectId("not-an-id"), null);
  assert.equal(toObjectId(""), null);
  assert.equal(toObjectId(undefined), null);
  assert.equal(toObjectId(null), null);
});

test("serializeDoc exposes id instead of _id", () => {
  const _id = new ObjectId();
  const result = serializeDoc({ _id, name: "Excavator", status: "approved" });
  assert.equal(result.id, _id.toString());
  assert.equal(result.name, "Excavator");
  assert.equal(result.status, "approved");
  assert.equal("_id" in result, false);
});

test("serializeDoc passes through null/undefined", () => {
  assert.equal(serializeDoc(null), null);
  assert.equal(serializeDoc(undefined), undefined);
});

test("asyncHandler forwards rejected promises to next", async () => {
  const failure = new Error("boom");
  let captured = null;
  const handler = asyncHandler(async () => {
    throw failure;
  });

  handler({}, {}, (error) => {
    captured = error;
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(captured, failure);
});

test("asyncHandler does not call next after a successful handler", async () => {
  let called = false;
  const handler = asyncHandler(async (_req, res) => {
    res.ok = true;
  });
  const res = {};

  handler({}, res, () => {
    called = true;
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(res.ok, true);
  assert.equal(called, false);
});

test("rentalUnits counts whole days for daily rentals", () => {
  assert.equal(rentalUnits("2026-01-01", "2026-01-04", "daily"), 3);
});

test("rentalUnits rounds weekly and monthly rentals up", () => {
  assert.equal(rentalUnits("2026-01-01", "2026-01-08", "weekly"), 1);
  assert.equal(rentalUnits("2026-01-01", "2026-01-15", "weekly"), 2);
  assert.equal(rentalUnits("2026-01-01", "2026-01-31", "monthly"), 1);
  assert.equal(rentalUnits("2026-01-01", "2026-03-05", "monthly"), 3);
});

test("rentalUnits returns zero for a non-positive range", () => {
  assert.equal(rentalUnits("2026-01-04", "2026-01-01", "daily"), 0);
  assert.equal(rentalUnits("2026-01-01", "2026-01-01", "daily"), 0);
});
