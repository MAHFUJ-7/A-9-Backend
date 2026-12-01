import test from "node:test";
import assert from "node:assert/strict";
import { buildUserQuery } from "../src/utils/userQuery.js";
import { escapeRegex } from "../src/utils/escapeRegex.js";

test("buildUserQuery returns an empty filter for no query", () => {
  assert.deepEqual(buildUserQuery(), {});
});

test("buildUserQuery accepts a known role", () => {
  assert.deepEqual(buildUserQuery({ role: "owner" }), { role: "owner" });
});

test("buildUserQuery ignores an unknown role", () => {
  assert.deepEqual(buildUserQuery({ role: "superuser" }), {});
});

test("buildUserQuery searches name, email and role case-insensitively", () => {
  const filter = buildUserQuery({ search: "  ayesha " });
  assert.equal(filter.$or.length, 3);
  assert.equal(filter.$or[0].name.$regex, "ayesha");
  assert.equal(filter.$or[0].name.$options, "i");
  assert.equal(filter.$or[1].email.$regex, "ayesha");
});

test("buildUserQuery combines a role filter with search", () => {
  const filter = buildUserQuery({ role: "customer", search: "rentforge.io" });
  assert.equal(filter.role, "customer");
  assert.equal(filter.$or[1].email.$regex, "rentforge\\.io");
});

test("escapeRegex neutralises regex metacharacters", () => {
  assert.equal(escapeRegex("a+b(c)[d]"), "a\\+b\\(c\\)\\[d\\]");
});
