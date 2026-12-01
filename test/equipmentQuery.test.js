import test from "node:test";
import assert from "node:assert/strict";
import { buildEquipmentQuery, buildSort } from "../src/utils/equipmentQuery.js";

test("buildEquipmentQuery returns an empty filter for no query", () => {
  assert.deepEqual(buildEquipmentQuery(), {});
});

test("buildEquipmentQuery maps catalogue filters", () => {
  const filter = buildEquipmentQuery({
    category: "Electronics",
    rentalType: "daily",
    availability: "available",
    minPrice: "10",
    maxPrice: "99",
  });

  assert.equal(filter.category, "Electronics");
  assert.equal(filter.rentalType, "daily");
  assert.deepEqual(filter.quantity, { $gt: 0 });
  assert.deepEqual(filter.price, { $gte: 10, $lte: 99 });
});

test("buildEquipmentQuery marks unavailable listings", () => {
  const filter = buildEquipmentQuery({ availability: "unavailable" });
  assert.deepEqual(filter.quantity, { $lte: 0 });
});

test("buildEquipmentQuery escapes regex characters in search", () => {
  const filter = buildEquipmentQuery({ search: "cat (320)" });
  assert.equal(filter.$or[0].name.$regex, "cat \\(320\\)");
  assert.equal(filter.$or[0].name.$options, "i");
});

test("buildEquipmentQuery lowercases owner email", () => {
  const filter = buildEquipmentQuery({ ownerEmail: "Owner@RentForge.io" });
  assert.equal(filter.ownerEmail, "owner@rentforge.io");
});

test("buildSort supports price and name ordering", () => {
  assert.deepEqual(buildSort("price_asc"), { price: 1, createdAt: -1 });
  assert.deepEqual(buildSort("price_desc"), { price: -1, createdAt: -1 });
  assert.deepEqual(buildSort("name_asc"), { name: 1 });
  assert.deepEqual(buildSort("name_desc"), { name: -1 });
});

test("buildSort falls back to newest first", () => {
  assert.deepEqual(buildSort(undefined), { createdAt: -1 });
  assert.deepEqual(buildSort("nonsense"), { createdAt: -1 });
});
