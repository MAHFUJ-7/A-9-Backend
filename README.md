# RentForge API — Equipment Rental Backend

Express 5 + MongoDB API for the RentForge equipment rental marketplace. It handles users and roles, equipment listings and moderation, bookings, favorites, reviews, analytics, Stripe Checkout and payment reconciliation.

## Submission links

| Item | URL |
| --- | --- |
| Live API | https://a-9-backend.onrender.com |
| Front-end site | https://a-9-frontend.onrender.com/ |
| Front-end repository | https://github.com/MAHFUJ-7/A-9-Frontend |
| Backend repository | https://github.com/MAHFUJ-7/A-9-Backend |
| Health check | https://a-9-backend.onrender.com/health |

## Recent updates (December 2026)

- Payments settle through one shared `settlePaidBooking` helper used by the Stripe success page, the signature-verified webhook and the sandbox flow. It writes the `payments` row, marks the booking `paid` / `confirmed` and decrements stock exactly once.
- Checkout checks the requested quantity before creating the booking. The booking is stored as `unpaid` first so Stripe metadata can reference it, then confirmed only after payment succeeds.
- Reviews are live: published testimonials feed the home page, and a renter with a completed booking can add one review per listing. Equipment pages show the average score and `canReview`.
- Admin and owner analytics return full dashboards: totals, pending queues, completed rentals, revenue/earnings and a rolling 12-month series. The admin UI surfaces all of them.
- Public equipment supports server-side search (name, category, location), filters for category, rental type, availability, `minPrice` and `maxPrice`, four sort modes and pagination.
- Startup creates the indexes used by the hot queries (equipment status/owner, booking history, payments and one-review-per-renter).
- The API is deployed on Render's free plan; the first request after inactivity can take 30–60 seconds.

## Highlights

- JWT bearer authentication with a shared secret issued by the Next.js auth bridge.
- Role-based authorization through `verifyToken` and `verifyRole(...)` / `verifyRenter` / `verifyOwner` / `verifyAdmin`.
- Roles are read from MongoDB on every request, so admin role changes and deletions apply immediately.
- Equipment moderation (`pending → approved/rejected`) and owner-only management.
- Booking lifecycle: `pending`, `confirmed`, `completed`, `cancelled`, with stock checks and one-time stock restoration.
- Stripe Checkout session creation, server-calculated totals, success-page confirmation and a signature-verified webhook. Payment finalization is idempotent.
- Owner and admin analytics: monthly earnings/bookings, status counts and role breakdowns.
- Consistent `{ message }` error responses and a central error handler.

## Tech stack

| Area | Packages |
| --- | --- |
| Runtime and server | Node.js 20.19+, Express 5 |
| Database | `mongodb` (official driver) |
| Auth | `jsonwebtoken` |
| Payments | `stripe` |
| HTTP and config | `cors`, `dotenv`, `cookie-parser` |
| Development | `nodemon` |

ES modules throughout. There is no ORM; queries use the MongoDB driver directly.

## Project structure

A single `index.js` holds the whole API, matching the flat layout used in Assignment 8's `Server-Side` folder: config, helpers, middlewares, every route and the boot sequence live in one file, top to bottom.

```
index.js                everything, in this order:
  1. imports + dotenv + app/CORS/JSON setup
  2. webhook route (before express.json, needs the raw body)
  3. connectToMongoDB() + indexes + col()
  4. helpers: asyncHandler, escapeRegex, toObjectId, serializeDoc,
     buildEquipmentQuery, buildSort, buildUserQuery, getStripe,
     rentalUnits, settlePaidBooking, finalizePaidSession
  5. middlewares: requestLogger, verifyToken, optionalToken,
     verifyRole / verifyRenter / verifyOwner / verifyAdmin,
     notFound, errorHandler
  6. health:  GET /  and  GET /health
  7. routes:  /api/auth, /api/users, /api/equipment, /api/favorites,
              /api/bookings, /api/payments, /api/reviews, /api/analytics
  8. startServer() + app.listen + SIGINT/SIGTERM shutdown
```

`startServer()` only runs when `index.js` is executed directly, so importing the file for inspection does not open a port or require a live database.

## Local setup

### 1. Prerequisites

- Node.js 20.19+ (the MongoDB driver's minimum)
- MongoDB (Atlas or local)
- Stripe test account (optional — bookings fall back to a built-in sandbox without a key)

### 2. Configure environment

Create a `.env` file in the project root and fill in the keys below — `.env` is gitignored, so it never leaves your machine.

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | no | API port (default `5000`) |
| `MONGODB_URI` | yes | MongoDB connection string |
| `DB_NAME` | no | Database name (default `equipment-rental`) |
| `JWT_SECRET` | yes | Must match the front end's `JWT_SECRET` |
| `JWT_ISSUER` | no | Token issuer (default `rentforge:auth`); must match the front end |
| `JWT_AUDIENCE` | no | Token audience (default `rentforge:api`); must match the front end |
| `STRIPE_SECRET_KEY` | yes* | Stripe secret key (test or live) |
| `STRIPE_WEBHOOK_SECRET` | yes* | Signing secret for the webhook endpoint |
| `CLIENT_URL` | yes | Comma-separated allowed front-end origins |
| `NODE_ENV` | no | `development` or `production` |

\* Required for real card payments. Without `STRIPE_SECRET_KEY` the checkout endpoint returns the built-in sandbox flow instead of failing, so bookings can still be created, paid and confirmed end-to-end. Set the key to switch to Stripe Checkout automatically; the sandbox endpoint then refuses to run.

### 3. Run

```bash
npm install
npm run dev     # nodemon
# or
npm start       # production
```

Seed demo content from the front-end repository (`npm run seed`) so both apps share the same MongoDB database.

## Environment and CORS notes

- Set `CLIENT_URL` to the exact deployed front-end origin(s), e.g. `https://a-9-frontend.onrender.com`. Multiple origins can be comma-separated. Requests without an origin (server-to-server, health checks, Stripe webhooks) are allowed.
- Browser requests from an origin that is **not** listed receive no CORS headers, so the browser blocks them while the API still answers normally (no 500s, no log noise).
- The Stripe webhook is mounted **before** `express.json()` so the raw body is preserved for signature verification.
- Never commit `.env` — it is gitignored and holds every credential.

## API reference

All protected routes expect `Authorization: Bearer <jwt>`.

### Auth

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| GET | `/api/auth/me` | any signed-in user | Current user from MongoDB |

### Users

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| GET | `/api/users/me` | signed-in | Profile |
| PATCH | `/api/users/me` | signed-in | Update name, image, phone, address |
| GET | `/api/users` | admin | List users with search |
| PATCH | `/api/users/me/become-owner` | signed-in customer | Enable owner tools (promotes `customer` → `owner`) |
| PATCH | `/api/users/:id/role` | admin | Change role (`customer`/`owner`/`admin`) |
| DELETE | `/api/users/:id` | admin | Delete a user (admin accounts are protected) |

### Equipment

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| GET | `/api/equipment` | public | Search/filter/sort/paginate approved listings |
| GET | `/api/equipment/featured` | public | Six featured approved listings |
| GET | `/api/equipment/categories` | public | Category counts |
| GET | `/api/equipment/mine` | owner | Owner's listings |
| GET | `/api/equipment/admin/all` | admin | Every listing, any status |
| GET | `/api/equipment/:id` | optional auth | Details; owners/admins can view unapproved listings |
| POST | `/api/equipment` | owner | Create a listing (enters `pending`) |
| PATCH | `/api/equipment/:id` | owner/admin | Update listing |
| PATCH | `/api/equipment/:id/status` | admin | Approve/reject |
| DELETE | `/api/equipment/:id` | owner/admin | Delete listing |

Query parameters for `GET /api/equipment`: `search`, `category`, `rentalType`, `availability`, `minPrice`, `maxPrice`, `sort`, `page`, `limit`. `availability` accepts `available` or `unavailable`; `sort` accepts `newest`, `price_asc`, `price_desc`, `name_asc` and `name_desc`. Search matches listing name, category and location, and every term is regex-escaped before use.

### Bookings

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| GET | `/api/bookings/my` | customer | Current customer's rentals |
| GET | `/api/bookings/owner` | owner | Bookings for the owner's equipment |
| GET | `/api/bookings/admin/all` | admin | All bookings |
| GET | `/api/bookings/:id` | participant/admin | Booking details |
| PATCH | `/api/bookings/:id/status` | owner/admin | Confirm, complete or cancel (customers may cancel their own pending booking) |
| DELETE | `/api/bookings/:id` | admin | Delete a booking |

Bookings are created by `POST /api/payments/create-checkout-session` so that inventory, totals and the Stripe session are always created together.

Cancelling an unpaid booking restores stock; paid cancellations restore stock once (`stockRestored`).

### Favorites

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| GET | `/api/favorites` | customer | Saved equipment with joined equipment docs |
| POST | `/api/favorites` | customer | Save equipment (`{ equipmentId }`) |
| DELETE | `/api/favorites/:equipmentId` | customer | Remove favorite |

### Payments

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| POST | `/api/payments/create-checkout-session` | customer | Create a booking and start Stripe Checkout (or the sandbox fallback) |
| POST | `/api/payments/confirm` | customer | Confirm a Stripe session after redirect |
| POST | `/api/payments/sandbox-confirm` | customer | Record a sandbox payment when no Stripe key is configured |
| POST | `/api/payments/webhook` | Stripe signature | `checkout.session.completed` reconciliation |

The checkout success URL is `/payment/success?session_id={CHECKOUT_SESSION_ID}&booking_id=<id>`; the cancel URL returns to the equipment page. Totals are computed on the server from the equipment rate and rental units. A shared `settlePaidBooking` helper marks the booking paid, writes the `payments` record and decrements stock exactly once — whether the payment came from Stripe or the sandbox. `paymentProvider` records which path was used (`stripe` or `sandbox`).

When `STRIPE_SECRET_KEY` is empty, `create-checkout-session` responds with `{ "sandbox": true, "url": "<front-end>/payment/sandbox?booking_id=<id>" }`. The sandbox page confirms through `POST /api/payments/sandbox-confirm`. This keeps the full booking flow demonstrable on free deployments without Stripe credentials; configure real keys for card payments.

### Reviews

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| GET | `/api/reviews` | public | Published reviews for the home page |
| GET | `/api/reviews/equipment/:equipmentId` | optional auth | Reviews + average for a listing; `canReview` tells the client whether the signed-in renter may add one |
| POST | `/api/reviews` | customer | Publish a review after a completed rental (one per equipment) |

### Analytics

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| GET | `/api/analytics/admin` | admin | Revenue, users, equipment, bookings, pending approvals, completed rentals, customer/owner split and a 12-month bookings + paid-revenue series |
| GET | `/api/analytics/owner` | owner | Owner listings, bookings, pending requests, completed rentals, total earnings and a 12-month earnings + bookings series |

Admin response keys: `totalUsers`, `totalEquipment`, `totalBookings`, `pendingApprovals`, `completedRentals`, `totalCustomers`, `totalOwners`, `totalRevenue`, `monthlyBookings[]` (`{ month, bookings, revenue }`).

Owner response keys: `totalListedEquipment`, `totalBookings`, `pendingRequests`, `completedRentals`, `totalEarnings`, `monthlyEarnings[]` (`{ month, earnings, bookings }`).

## Data model

| Collection | Key fields |
| --- | --- |
| `users` | Better Auth fields + `role`, `phone`, `address` |
| `equipment` | owner snapshot, name, category, location, rates, `rentalType`, `quantity`, `status`, terms |
| `bookings` | customer/owner snapshots, dates, `rentalUnits`, `totalAmount`, `paymentStatus`, `bookingStatus`, `stockRestored` |
| `payments` | booking/session ids, amount, currency, `status`, `paidAt` |
| `favorites` | `userEmail`, `equipmentId` |
| `reviews` | name, role, rating, comment, avatar, `userEmail`, optional `equipmentId`/`ownerEmail` |

**Statuses:** equipment `pending` / `approved` / `rejected`; bookings `pending` / `confirmed` / `completed` / `cancelled`; payments `unpaid` / `paid`; rental types `daily` / `weekly` / `monthly`.

Equipment reviews are only accepted from a renter with a `completed` booking for that listing, and only once per listing. They are stored in the same `reviews` collection as the seeded home-page testimonials (`status: "published"`).

## Stripe webhook setup

Local:

```bash
stripe listen --forward-to localhost:5000/api/payments/webhook
```

Production:

1. Add the endpoint `https://<api-domain>/api/payments/webhook` in the Stripe dashboard.
2. Subscribe to `checkout.session.completed`.
3. Copy the signing secret into `STRIPE_WEBHOOK_SECRET` and redeploy.

## Deployment

Both repositories ship a `render.yaml` blueprint: one for the front end and one for this API. The two repositories are deployed as separate Render services that share the same MongoDB database and JWT settings.

### Back end

1. Deploy the Express API (Render, Railway, Fly.io or similar) with Node 20.19+. `render.yaml` in this repo pins the runtime and health check.
2. Set `MONGODB_URI`, `DB_NAME`, `JWT_SECRET`, `CLIENT_URL` and `NODE_ENV=production`. Add `JWT_ISSUER` / `JWT_AUDIENCE` when overriding the defaults (`rentforge:auth` / `rentforge:api`). Add `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` for card payments; without them the sandbox checkout keeps the booking flow working.
3. Health check path is `/health`; the service must respond `200` with `{"ok":true,"database":"connected"}` before you wire the front end to it.
4. Register the production Stripe webhook at `https://<api-domain>/api/payments/webhook`, subscribe to `checkout.session.completed`, then restart so `STRIPE_WEBHOOK_SECRET` is picked up.
5. Set `CLIENT_URL` to the exact front-end origin(s) **after** Render gives you the domain, then redeploy the API. A stale `CLIENT_URL` is the usual cause of browser CORS errors in production.

## Verification snapshot (December 2026)

Checked against the live API:

- `GET /health` returns `200` with `{"ok":true,"database":"connected"}`.
- `GET /api/equipment` search, category, rental-type, price-range and availability filters return filtered results; all sort modes are ordered correctly; pagination returns `total`, `page` and `totalPages`.
- `GET /api/equipment/featured` returns six approved listings; `GET /api/equipment/categories` returns the six seeded categories with counts and minimum prices.
- `GET /api/reviews` returns the six published home-page reviews; equipment reviews return the average and `canReview` for the signed-in renter.
- RBAC middleware rejects missing/invalid tokens with `401` and wrong-role tokens with `403`; roles are re-read from MongoDB on every request.
- Admin and owner analytics return the exact keys listed above, including the 12-month series.
- Stripe checkout creates a real `cs_test_…` session and `POST /api/payments/sandbox-confirm` returns `409` while a Stripe key is configured. CORS accepts the live frontend origin and blocks unknown origins.
- Booking settlement is idempotent: repeating confirmation for the same session does not duplicate the `payments` row or decrement stock twice.

## Notes and limitations

- Availability is quantity-based, not date-based: a booking is rejected when the requested quantity exceeds remaining stock, and stock is decremented after payment. Overlapping date ranges are not checked, and stock is not returned automatically when a rental period ends (an owner or admin cancellation restores it once).
- Bookings are created as `unpaid` before the redirect so Stripe metadata can reference them; they become `paid` / `confirmed` only after confirmation or a verified webhook event.
- Owner earnings are analytics values from paid payments; there is no automated bank payout.
- Email notifications and a `node-cron` auto-completion job are not implemented.
- The live service runs on Render's free plan: it sleeps after inactivity, and the first request can take 30–60 seconds.
- Stripe runs in test mode in the demo deployment, so no real cards are charged.

## Security notes

- JWT payloads are short-lived (1 day) and issued only by the Next.js auth bridge.
- Express re-reads the user and role from MongoDB on every request, so revoked or changed roles stop working immediately.
- Webhook events are signature-verified; JSON body parsing is intentionally skipped for that route.
- Admin deletion refuses to remove admin accounts; owners cannot book or manage other owners' listings.
