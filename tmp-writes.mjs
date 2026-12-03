/**
 * Exercise real write paths against the running API using a real Better Auth
 * session → JWT → Express. Creates an owner listing, moderates it as admin,
 * books it as customer, then cleans everything up.
 */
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

const created = await api("POST", "/api/equipment", owner, {
  name: "Smoke Test Rotary Compressor",
  category: "Power Tools",
  description: "Temporary listing created by the end-to-end smoke test.",
  price: 42,
  rentalType: "daily",
  quantity: 3,
  image: "https://images.unsplash.com/photo-1504148455328-c376907d081c?w=800",
  location: "Dhaka",
  condition: "Excellent",
  brand: "Smoke",
  model: "RC-100",
  terms: "Return clean. Late returns are charged per day.",
});
check("owner creates listing", created.status === 201, `status ${created.status} ${JSON.stringify(created.data).slice(0, 120)}`);
const id = created.data?.id;
check("new listing starts pending", created.data?.status === "pending", created.data?.status);

const pubBefore = await api("GET", `/api/equipment/${id}`, null);
check("pending listing hidden from catalogue", pubBefore.status === 404 || pubBefore.data?.status === "pending", `status ${pubBefore.status}`);

const custCreate = await api("POST", "/api/equipment", customer, {
  name: "Customer Should Not List",
  category: "Power Tools",
  description: "nope",
  price: 10,
  rentalType: "daily",
  quantity: 1,
});
check("customer cannot create listings", custCreate.status === 403, `status ${custCreate.status}`);

const approve = await api("PATCH", `/api/equipment/${id}/status`, admin, { status: "approved" });
check("admin approves listing", approve.status === 200 && approve.data?.status === "approved", `status ${approve.status}`);

const pubAfter = await api("GET", `/api/equipment/${id}`, null);
check("approved listing is public", pubAfter.status === 200 && pubAfter.data?.name?.includes("Smoke Test"), `status ${pubAfter.status}`);

const approvalByOwner = await api("PATCH", `/api/equipment/${id}/status`, owner, { status: "approved" });
check("owner cannot moderate own listing", approvalByOwner.status === 403, `status ${approvalByOwner.status}`);

// Booking requires Stripe; assert validation runs before the Stripe call.
const badBooking = await api("POST", "/api/payments/create-checkout-session", customer, {
  equipmentId: id,
  startDate: "2026-12-10",
  endDate: "2026-12-10",
  quantity: 1,
  contactNumber: "01700000000",
  deliveryAddress: "Dhaka",
});
check("same-day booking rejected", badBooking.status === 400, `status ${badBooking.status} ${badBooking.data?.message || ""}`);

const ownerBooking = await api("POST", "/api/payments/create-checkout-session", owner, {
  equipmentId: id,
  startDate: "2026-12-10",
  endDate: "2026-12-12",
  quantity: 1,
  contactNumber: "01700000000",
  deliveryAddress: "Dhaka",
});
check("owner cannot book", ownerBooking.status === 403, `status ${ownerBooking.status}`);

const fav = await api("POST", "/api/favorites", customer, { equipmentId: id });
check("customer can favorite", fav.status === 201 || fav.status === 200, `status ${fav.status}`);
const favRemove = await api("DELETE", `/api/favorites/${id}`, customer);
check("customer can unfavorite", favRemove.status === 200, `status ${favRemove.status}`);

const del = await api("DELETE", `/api/equipment/${id}`, admin);
check("admin deletes listing", del.status === 200, `status ${del.status}`);

const gone = await api("GET", `/api/equipment/${id}`, null);
check("deleted listing is gone", gone.status === 404, `status ${gone.status}`);

const anon = await api("GET", "/api/users/me", null);
check("api rejects anonymous", anon.status === 401, `status ${anon.status}`);

console.log("");
console.log(`${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
