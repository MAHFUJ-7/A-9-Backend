import test from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { toObjectId } from "../src/utils/objectId.js";
import { serializeDoc } from "../src/utils/serialize.js";
import { asyncHandler } from "../src/utils/asyncHandler.js";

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
