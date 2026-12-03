const BASE = "http://localhost:3100";
const API = "http://localhost:5000";
let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? ` - ${detail}` : ""}`); }
  else { fail += 1; console.log(`FAIL ${name}${detail ? ` - ${detail}` : ""}`); }
};

async function login(email, password) {
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`login failed for ${email}: ${res.status}`);
  const cookie = (res.headers.getSetCookie?.() || []).find((c) => c.startsWith("better-auth.session_token="));
  const tokenRes = await fetch(`${BASE}/api/backend-token`, {
    method: "POST",
    headers: { Cookie: cookie.split(";")[0], Origin: BASE },
  });
  const { token } = await tokenRes.json();
  return `Bearer ${token}`;
}

async function api(method, path, token, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

const owner = await login("owner@rentforge.io", "Owner@123");
const admin = await login("admin@rentforge.io", "Admin@123");
const customer = await login("customer@rentforge.io", "Customer@123");

// --- Bookings ---
const mine = await api("GET", "/api/bookings/my", customer);
const myBookings = Array.isArray(mine.data) ? mine.data : [];
check("customer lists own bookings", mine.status === 200 && myBookings.length === 3, `${myBookings.length} bookings`);

const ownerList = await api("GET", "/api/bookings/owner", owner);
const ownerBookings = Array.isArray(ownerList.data) ? ownerList.data : [];
check("owner lists own rentals", ownerList.status === 200 && ownerBookings.length > 0, `${ownerBookings.length} rentals`);

const adminList = await api("GET", "/api/bookings/admin/all", admin);
check("admin lists all bookings", adminList.status === 200 && (adminList.data || []).length >= ownerBookings.length, `${(adminList.data || []).length} bookings`);

check(
  "customer cannot read the admin booking feed",
  (await api("GET", "/api/bookings/admin/all", customer)).status === 403,
);

const confirmed = myBookings.find((b) => b.bookingStatus === "confirmed");
check("customer has a confirmed booking", Boolean(confirmed));
if (confirmed) {
  const byCustomer = await api("PATCH", `/api/bookings/${confirmed.id}/status`, customer, { status: "confirmed" });
  check("customer cannot self-confirm", byCustomer.status === 403 || byCustomer.status === 400, `status ${byCustomer.status}`);

  const stockBefore = (await api("GET", `/api/equipment/${confirmed.equipmentId}`, null)).data?.quantity;

  const completed = await api("PATCH", `/api/bookings/${confirmed.id}/status`, owner, { status: "completed" });
  check("owner completes booking", completed.status === 200 && completed.data?.bookingStatus === "completed", `status ${completed.status}`);

  const stockAfterComplete = (await api("GET", `/api/equipment/${confirmed.equipmentId}`, null)).data?.quantity;
  check("completing leaves stock untouched", stockBefore === stockAfterComplete, `${stockBefore} -> ${stockAfterComplete}`);

  const redo = await api("PATCH", `/api/bookings/${confirmed.id}/status`, owner, { status: "completed" });
  check("completed booking is terminal", redo.status === 400, `status ${redo.status}`);

  // Put the demo data back the way the seed left it.
  const { MongoClient } = await import("mongodb");
  const mc = new MongoClient("mongodb://127.0.0.1:27017");
  await mc.connect();
  await mc.db("equipment-rental").collection("bookings").updateOne(
    { _id: { $eq: new (await import("mongodb")).ObjectId(confirmed.id) } },
    { $set: { bookingStatus: "confirmed" } },
  );
  await mc.close();
  check("demo booking restored", true, "status back to confirmed");
}

// --- Reviews ---
const equipmentId = "6b0ea35f86febc2388b08e7b"; // customer has a completed rental here
const equipmentReviews = await api("GET", `/api/reviews/equipment/${equipmentId}`, customer);
check("equipment reviews load", equipmentReviews.status === 200, `status ${equipmentReviews.status}`);
check("verified renter is allowed to review", equipmentReviews.data?.canReview === true, String(equipmentReviews.data?.canReview));

const adminView = await api("GET", `/api/reviews/equipment/${equipmentId}`, admin);
check("admin without a rental cannot review", adminView.data?.canReview === false, String(adminView.data?.canReview));

const shortReview = await api("POST", "/api/reviews", customer, { equipmentId, rating: 5, comment: "too short" });
check("short review rejected", shortReview.status === 400, `status ${shortReview.status}`);

const badRating = await api("POST", "/api/reviews", customer, { equipmentId, rating: 9, comment: "A perfectly reasonable length comment." });
check("out-of-range rating rejected", badRating.status === 400, `status ${badRating.status}`);

const created = await api("POST", "/api/reviews", customer, {
  equipmentId,
  rating: 5,
  comment: "Collected this hammer drill for a weekend job and it performed flawlessly.",
});
check("verified renter can publish a review", created.status === 201, `status ${created.status} ${created.data?.message || ""}`);

if (created.status === 201) {
  const dupe = await api("POST", "/api/reviews", customer, {
    equipmentId,
    rating: 4,
    comment: "Trying to review the same equipment twice should fail.",
  });
  check("duplicate review blocked", dupe.status === 400, `status ${dupe.status}`);

  const { MongoClient, ObjectId } = await import("mongodb");
  const mc = new MongoClient("mongodb://127.0.0.1:27017");
  await mc.connect();
  await mc.db("equipment-rental").collection("reviews").deleteOne({ _id: new ObjectId(created.data.id) });
  await mc.close();
  check("test review cleaned up", true);
}

const listAll = await api("GET", "/api/reviews", null);
check("public review list is readable", listAll.status === 200 && (listAll.data || []).length > 0, `${(listAll.data || []).length} reviews`);

// --- Admin guards ---
const adminMe = await api("GET", "/api/users/me", admin);
const selfDemote = await api("PATCH", `/api/users/${adminMe.data?.id}/role`, admin, { role: "customer" });
check("admin cannot demote self", selfDemote.status === 400, `status ${selfDemote.status}`);

const ayeshaMe = { data: { id: "6b0ea35ea877b3c24d06253c" } };
const promote = await api("PATCH", `/api/users/${ayeshaMe.data?.id}/role`, admin, { role: "owner" });
check("admin changes another user's role", promote.status === 200 && promote.data?.role === "owner", `status ${promote.status}`);
await api("PATCH", `/api/users/${ayeshaMe.data?.id}/role`, admin, { role: "customer" });

const selfDelete = await api("DELETE", `/api/users/${adminMe.data?.id}`, admin);
check("admin cannot delete self", selfDelete.status === 400, `status ${selfDelete.status}`);

// --- Analytics ---
const ownerAnalytics = await api("GET", "/api/analytics/owner", owner);
check("owner analytics load", ownerAnalytics.status === 200, `status ${ownerAnalytics.status}`);
const adminAnalytics = await api("GET", "/api/analytics/admin", admin);
check("admin analytics load", adminAnalytics.status === 200, `status ${adminAnalytics.status}`);
check("customer blocked from analytics", (await api("GET", "/api/analytics/admin", customer)).status === 403);

console.log("");
console.log(`${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
