const BASE = "http://localhost:3100";

async function attempt(i) {
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: BASE,
      // Simulate a real visitor arriving through a proxy.
      "x-forwarded-for": "203.0.113.7",
    },
    body: JSON.stringify({ email: "customer@rentforge.io", password: "WrongPass1" }),
  });
  return res.status;
}

const statuses = [];
for (let i = 0; i < 8; i += 1) statuses.push(await attempt(i));
console.log("bad-password attempts:", statuses.join(","));

const good = await fetch(`${BASE}/api/auth/sign-in/email`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: BASE, "x-forwarded-for": "198.51.100.22" },
  body: JSON.stringify({ email: "owner@rentforge.io", password: "Owner@123" }),
});
console.log("valid sign-in from a different IP:", good.status);

const badAgain = await fetch(`${BASE}/api/auth/sign-in/email`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: BASE },
  body: JSON.stringify({ email: "nobody@example.com", password: "WrongPass1" }),
});
console.log("attempt without forwarded header:", badAgain.status);
