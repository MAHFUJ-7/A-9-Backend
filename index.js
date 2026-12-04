import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { MongoClient, ObjectId, ServerApiVersion } from 'mongodb';
import jwt from 'jsonwebtoken';
import Stripe from 'stripe';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

dotenv.config();

const PORT = process.env.PORT || 5000;
const DB_NAME = process.env.DB_NAME || 'equipment-rental';
const CLIENT_URLS = (process.env.CLIENT_URL || 'http://localhost:3000')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const app = express();

// Render/Railway/Fly and most reverse proxies terminate TLS and forward the
// client IP in X-Forwarded-For. Trusting the proxy keeps logged IPs correct in
// production.
app.set('trust proxy', 1);

app.use(
  cors({
    origin(origin, callback) {
      // Same-origin, server-to-server and webhook calls arrive without an
      // Origin header, so they are always allowed. Unknown browser origins get
      // no CORS headers (the browser blocks the response) instead of a 500.
      if (!origin || CLIENT_URLS.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
  }),
);

app.use(requestLogger);

// Stripe signs the raw request body, so this route must be registered before
// express.json() parses it.
app.post('/api/payments/webhook', express.raw({ type: 'application/json' }), stripeWebhook);

app.use(express.json({ limit: '2mb' }));

/* -------------------------------------------------------------------------- */
/*                                  Database                                  */
/* -------------------------------------------------------------------------- */

const client = new MongoClient(process.env.MONGODB_URI || 'mongodb://localhost:27017', {
  serverSelectionTimeoutMS: 8000,
  serverApi: {
    version: ServerApiVersion.v1,
    strict: false,
    deprecationErrors: true,
  },
});

let db = null;

export async function connectToMongoDB() {
  if (db) return db;

  await client.connect();
  const database = client.db(DB_NAME);

  // Better Auth owns the users collection indexes (it creates a unique email
  // index during setup), so the API must not add a competing index here.
  const favorites = database.collection('favorites');
  // Earlier builds indexed favorites by `userId` while the API stores
  // `userEmail`. Drop that index so it cannot block multiple users from saving
  // the same piece of equipment.
  try {
    await favorites.dropIndex('userId_1_equipmentId_1');
  } catch {
    // The legacy index does not exist on fresh databases.
  }
  await favorites.createIndex({ userEmail: 1, equipmentId: 1 }, { unique: true });
  await favorites.createIndex({ userEmail: 1, createdAt: -1 });

  await database
    .collection('equipment')
    .createIndex({ name: 'text', category: 'text', location: 'text' });
  await database.collection('equipment').createIndex({ status: 1, createdAt: -1 });
  await database.collection('equipment').createIndex({ ownerEmail: 1, createdAt: -1 });

  await database.collection('bookings').createIndex({ customerEmail: 1, createdAt: -1 });
  await database.collection('bookings').createIndex({ ownerEmail: 1, createdAt: -1 });
  await database.collection('bookings').createIndex({ equipmentId: 1, startDate: -1 });

  await database
    .collection('payments')
    .createIndex({ stripeSessionId: 1 }, { unique: true, sparse: true });

  await database.collection('reviews').createIndex({ createdAt: -1 });
  await database.collection('reviews').createIndex({ equipmentId: 1, createdAt: -1 });
  try {
    await database
      .collection('reviews')
      .createIndex({ userEmail: 1, equipmentId: 1 }, { unique: true, sparse: true });
  } catch {
    // Existing demo data may predate the one-review-per-renter rule.
  }

  db = database;
  console.log(`Connected to MongoDB database: ${DB_NAME}`);
  return db;
}

export function getDB() {
  if (!db) {
    const error = new Error('Database is not connected');
    error.status = 503;
    throw error;
  }
  return db;
}

function col(name) {
  return getDB().collection(name);
}

/* -------------------------------------------------------------------------- */
/*                                  Helpers                                   */
/* -------------------------------------------------------------------------- */

function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/** Escapes user input before it is used inside a Mongo `$regex`. */
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toObjectId(id) {
  if (!ObjectId.isValid(id)) return null;
  return new ObjectId(id);
}

function serializeDoc(doc) {
  if (!doc) return doc;
  const { _id, ...rest } = doc;
  return { id: _id?.toString?.() ?? _id, ...rest };
}

const SORT_OPTIONS = {
  newest: { createdAt: -1 },
  price_asc: { price: 1, createdAt: -1 },
  price_desc: { price: -1, createdAt: -1 },
  name_asc: { name: 1 },
  name_desc: { name: -1 },
};

/** Builds the Mongo filter used by the public catalogue and admin lists. */
function buildEquipmentQuery(query = {}) {
  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.category) filter.category = query.category;
  if (query.rentalType) filter.rentalType = query.rentalType;
  if (query.ownerEmail) filter.ownerEmail = String(query.ownerEmail).toLowerCase();

  if (query.availability === 'available') filter.quantity = { $gt: 0 };
  if (query.availability === 'unavailable') filter.quantity = { $lte: 0 };

  const minPrice = Number(query.minPrice);
  const maxPrice = Number(query.maxPrice);
  if (!Number.isNaN(minPrice) || !Number.isNaN(maxPrice)) {
    filter.price = {};
    if (!Number.isNaN(minPrice)) filter.price.$gte = minPrice;
    if (!Number.isNaN(maxPrice)) filter.price.$lte = maxPrice;
  }

  const search = String(query.search || '').trim();
  if (search) {
    const safe = escapeRegex(search);
    filter.$or = [
      { name: { $regex: safe, $options: 'i' } },
      { category: { $regex: safe, $options: 'i' } },
      { location: { $regex: safe, $options: 'i' } },
    ];
  }
  return filter;
}

function buildSort(sort) {
  return SORT_OPTIONS[sort] || SORT_OPTIONS.newest;
}

/** Builds the Mongo filter for the admin user list. */
function buildUserQuery(query = {}) {
  const filter = {};

  const role = String(query.role || '').trim();
  if (['customer', 'owner', 'admin'].includes(role)) filter.role = role;

  const search = String(query.search || '').trim();
  if (search) {
    const safe = escapeRegex(search);
    filter.$or = [
      { name: { $regex: safe, $options: 'i' } },
      { email: { $regex: safe, $options: 'i' } },
      { role: { $regex: safe, $options: 'i' } },
    ];
  }

  return filter;
}

function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    const error = new Error('Payments are not configured on this server');
    error.status = 503;
    throw error;
  }
  return new Stripe(key);
}

function daysBetween(start, end) {
  const s = new Date(start);
  const e = new Date(end);
  const ms = e.setHours(0, 0, 0, 0) - s.setHours(0, 0, 0, 0);
  return Math.ceil(ms / (1000 * 60 * 60 * 24));
}

function rentalUnits(start, end, rentalType) {
  const days = daysBetween(start, end);
  if (days <= 0) return 0;
  if (rentalType === 'weekly') return Math.ceil(days / 7);
  if (rentalType === 'monthly') return Math.ceil(days / 30);
  return days; // daily
}

/**
 * Marks a booking as paid exactly once and writes the matching `payments`
 * record. Called from both the success-page confirmation and the Stripe
 * webhook, so the update is guarded against duplicate delivery.
 */
async function finalizePaidSession(session) {
  if (!session?.id || session.payment_status !== 'paid') {
    return { ok: false, reason: 'Payment is not completed' };
  }

  const oid = toObjectId(session.metadata?.bookingId);
  if (!oid) return { ok: false, reason: 'Invalid booking reference' };

  const bookings = col('bookings');
  const payments = col('payments');
  const equipment = col('equipment');

  const booking = await bookings.findOne({ _id: oid });
  if (!booking) return { ok: false, reason: 'Booking not found' };

  if (booking.paymentStatus === 'paid') {
    return { ok: true, booking: serializeDoc(booking), alreadyProcessed: true };
  }

  const updated = await bookings.findOneAndUpdate(
    { _id: oid, paymentStatus: { $ne: 'paid' } },
    {
      $set: {
        paymentStatus: 'paid',
        bookingStatus: 'confirmed',
        stripeSessionId: session.id,
        stripePaymentIntentId: session.payment_intent || null,
        paidAt: new Date(),
        updatedAt: new Date(),
      },
    },
    { returnDocument: 'after' },
  );

  if (!updated) {
    const existing = await bookings.findOne({ _id: oid });
    return { ok: true, booking: serializeDoc(existing), alreadyProcessed: true };
  }

  await payments.updateOne(
    { stripeSessionId: session.id },
    {
      $set: {
        bookingId: oid.toString(),
        stripeSessionId: session.id,
        stripePaymentIntentId: session.payment_intent || null,
        customerEmail: updated.customerEmail,
        ownerEmail: updated.ownerEmail,
        equipmentId: updated.equipmentId,
        equipmentName: updated.equipmentName,
        amount: updated.totalAmount,
        currency: updated.currency || 'usd',
        status: 'paid',
        paidAt: new Date(),
        updatedAt: new Date(),
      },
      $setOnInsert: { createdAt: new Date() },
    },
    { upsert: true },
  );

  // The stock decrement is guarded by quantity so a duplicate webhook delivery
  // cannot remove units twice.
  await equipment.updateOne(
    { _id: toObjectId(updated.equipmentId), quantity: { $gte: updated.quantity } },
    { $inc: { quantity: -updated.quantity }, $set: { updatedAt: new Date() } },
  );

  return { ok: true, booking: serializeDoc(updated) };
}

/* -------------------------------------------------------------------------- */
/*                                Middlewares                                 */
/* -------------------------------------------------------------------------- */

function requestLogger(req, res, next) {
  const startedAt = Date.now();
  req.id = req.headers['x-request-id'] || randomUUID();
  res.setHeader('X-Request-Id', req.id);

  res.on('finish', () => {
    if (process.env.NODE_ENV === 'test') return;
    const duration = Date.now() - startedAt;
    console.log(
      `${req.method} ${req.originalUrl} ${res.statusCode} ${duration}ms request=${req.id}`,
    );
  });

  next();
}

function readBearerToken(req) {
  const authHeader = req.headers.authorization || req.headers.Authorization;
  return authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
}

function verifyJwtSignature(token) {
  return jwt.verify(token, process.env.JWT_SECRET, {
    issuer: process.env.JWT_ISSUER || 'rentforge:auth',
    audience: process.env.JWT_AUDIENCE || 'rentforge:api',
  });
}

async function loadUser(email) {
  const user = await col('users').findOne({ email });
  if (!user) return null;
  return {
    uid: user.id || user._id?.toString(),
    email: user.email,
    name: user.name || '',
    image: user.image || '',
    role: user.role || 'customer',
  };
}

/**
 * Verifies the bearer token issued by the Next.js auth bridge and loads the
 * current user from MongoDB. Reading the role from the database means role
 * changes made by an admin take effect immediately instead of waiting for an
 * existing JWT to expire.
 */
async function verifyToken(req, res, next) {
  const token = readBearerToken(req);
  if (!token) {
    return res.status(401).json({ message: 'Unauthorized: token missing' });
  }

  let decoded;
  try {
    decoded = verifyJwtSignature(token);
  } catch {
    return res.status(401).json({ message: 'Unauthorized: invalid or expired token' });
  }

  const email = String(decoded.email || '')
    .trim()
    .toLowerCase();
  if (!email) {
    return res.status(401).json({ message: 'Unauthorized: token has no identity' });
  }

  try {
    const user = await loadUser(email);
    if (!user) {
      return res.status(401).json({ message: 'Unauthorized: account not found' });
    }
    req.user = user;
    req.tokenPayload = decoded;
    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Best-effort authentication for endpoints that are public but show extra
 * information to signed-in owners/admins (for example an unapproved listing
 * preview). Invalid tokens are ignored instead of failing the request.
 */
async function optionalToken(req, _res, next) {
  const token = readBearerToken(req);
  if (!token) return next();

  try {
    const decoded = verifyJwtSignature(token);
    const email = String(decoded.email || '')
      .trim()
      .toLowerCase();
    if (email) {
      const user = await loadUser(email);
      if (user) req.user = user;
    }
    next();
  } catch {
    next();
  }
}

function verifyRole(...allowedRoles) {
  return (req, res, next) => {
    const role = req.user?.role;
    if (!role || !allowedRoles.includes(role)) {
      return res.status(403).json({ message: 'Forbidden: insufficient role permissions' });
    }
    next();
  };
}

const verifyAdmin = verifyRole('admin');
const verifyOwner = verifyRole('owner');
const verifyRenter = verifyRole('customer');

function notFound(req, res) {
  res.status(404).json({
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

function errorHandler(err, _req, res, _next) {
  console.error(err);
  const status = err.status || err.statusCode || 500;
  res.status(status).json({
    message: err.message || 'Internal server error',
  });
}

/* -------------------------------------------------------------------------- */
/*                                   Health                                   */
/* -------------------------------------------------------------------------- */

app.get('/', (_req, res) => {
  res.json({ ok: true, message: 'Equipment Rental Platform API' });
});

app.get('/health', async (_req, res) => {
  try {
    await connectToMongoDB();
    await getDB().command({ ping: 1 });
    res.json({
      ok: true,
      database: 'connected',
      uptime: Math.round(process.uptime()),
    });
  } catch {
    res.status(503).json({ ok: false, database: 'unavailable' });
  }
});

/* -------------------------------------------------------------------------- */
/*                                    Auth                                    */
/* -------------------------------------------------------------------------- */

app.get(
  '/api/auth/me',
  verifyToken,
  asyncHandler(async (req, res) => {
    const user = await col('users').findOne({ email: req.user.email.toLowerCase() });
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(serializeDoc(user));
  }),
);

/* -------------------------------------------------------------------------- */
/*                                   Users                                    */
/* -------------------------------------------------------------------------- */

app.get(
  '/api/users/me',
  verifyToken,
  asyncHandler(async (req, res) => {
    const user = await col('users').findOne({ email: req.user.email.toLowerCase() });
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(serializeDoc(user));
  }),
);

app.patch(
  '/api/users/me',
  verifyToken,
  asyncHandler(async (req, res) => {
    const { name, image, phone, address } = req.body || {};
    const updates = { updatedAt: new Date() };
    if (name !== undefined) updates.name = String(name).trim();
    if (image !== undefined) updates.image = String(image).trim();
    if (phone !== undefined) updates.phone = String(phone).trim();
    if (address !== undefined) updates.address = String(address).trim();

    const result = await col('users').findOneAndUpdate(
      { email: req.user.email.toLowerCase() },
      { $set: updates },
      { returnDocument: 'after' },
    );
    res.json(serializeDoc(result));
  }),
);

app.patch(
  '/api/users/me/become-owner',
  verifyToken,
  asyncHandler(async (req, res) => {
    const users = col('users');
    const user = await users.findOne({ email: req.user.email.toLowerCase() });
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.role === 'owner' || user.role === 'admin') {
      return res.json(serializeDoc(user));
    }

    const result = await users.findOneAndUpdate(
      { _id: user._id },
      { $set: { role: 'owner', updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    res.json(serializeDoc(result));
  }),
);

app.get(
  '/api/users',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const filter = buildUserQuery(req.query);
    const list = await col('users').find(filter).sort({ createdAt: -1 }).toArray();
    res.json(list.map(serializeDoc));
  }),
);

app.patch(
  '/api/users/:id/role',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid user id' });
    const { role } = req.body || {};
    if (!['customer', 'owner', 'admin'].includes(role)) {
      return res.status(400).json({ message: 'Invalid role' });
    }

    const users = col('users');
    const target = await users.findOne({ _id: id });
    if (!target) return res.status(404).json({ message: 'User not found' });
    if (target.email === req.user.email && role !== 'admin') {
      return res.status(400).json({ message: 'You cannot demote your own admin account' });
    }

    const result = await users.findOneAndUpdate(
      { _id: id },
      { $set: { role, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    res.json(serializeDoc(result));
  }),
);

app.delete(
  '/api/users/:id',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid user id' });

    const users = col('users');
    const target = await users.findOne({ _id: id });
    if (!target) return res.status(404).json({ message: 'User not found' });
    if (target.email === req.user.email) {
      return res.status(400).json({ message: 'You cannot delete your own account' });
    }
    if (target.role === 'admin') {
      return res.status(400).json({ message: 'Admin accounts must be demoted before deletion' });
    }

    await users.deleteOne({ _id: id });
    res.json({ ok: true });
  }),
);

/* -------------------------------------------------------------------------- */
/*                                  Equipment                                 */
/* -------------------------------------------------------------------------- */

app.get(
  '/api/equipment',
  asyncHandler(async (req, res) => {
    const equipment = col('equipment');
    const filter = buildEquipmentQuery(req.query);
    if (!filter.status) filter.status = 'approved';

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 12));
    const skip = (page - 1) * limit;
    const sort = buildSort(req.query.sort);

    const [items, total] = await Promise.all([
      equipment.find(filter).sort(sort).skip(skip).limit(limit).toArray(),
      equipment.countDocuments(filter),
    ]);

    res.json({
      items: items.map(serializeDoc),
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  }),
);

app.get(
  '/api/equipment/featured',
  asyncHandler(async (req, res) => {
    const limit = Math.min(12, Math.max(1, parseInt(req.query.limit, 10) || 6));
    const items = await col('equipment')
      .find({ status: 'approved' })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    res.json(items.map(serializeDoc));
  }),
);

app.get(
  '/api/equipment/categories',
  asyncHandler(async (_req, res) => {
    const items = await col('equipment')
      .aggregate([
        { $match: { status: 'approved' } },
        {
          $group: {
            _id: '$category',
            count: { $sum: 1 },
            minPrice: { $min: '$price' },
          },
        },
        { $sort: { count: -1 } },
      ])
      .toArray();
    res.json(items.map((item) => ({ category: item._id, count: item.count, minPrice: item.minPrice })));
  }),
);

app.get(
  '/api/equipment/mine',
  verifyToken,
  verifyOwner,
  asyncHandler(async (req, res) => {
    const items = await col('equipment')
      .find({ ownerEmail: req.user.email.toLowerCase() })
      .sort({ createdAt: -1 })
      .toArray();
    res.json(items.map(serializeDoc));
  }),
);

app.get(
  '/api/equipment/admin/all',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (_req, res) => {
    const items = await col('equipment').find().sort({ createdAt: -1 }).toArray();
    res.json(items.map(serializeDoc));
  }),
);

app.get(
  '/api/equipment/:id',
  optionalToken,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid equipment id' });
    const item = await col('equipment').findOne({ _id: id });
    if (!item) return res.status(404).json({ message: 'Equipment not found' });

    const isOwner = req.user?.email && item.ownerEmail === req.user.email.toLowerCase();
    const isAdmin = req.user?.role === 'admin';
    if (item.status !== 'approved' && !isOwner && !isAdmin) {
      return res.status(404).json({ message: 'Equipment not found' });
    }
    res.json(serializeDoc(item));
  }),
);

app.post(
  '/api/equipment',
  verifyToken,
  verifyOwner,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const required = [
      'name',
      'description',
      'category',
      'location',
      'price',
      'rentalType',
      'quantity',
      'condition',
      'brand',
      'model',
      'image',
      'terms',
    ];
    for (const field of required) {
      if (body[field] === undefined || body[field] === null || String(body[field]).trim() === '') {
        return res.status(400).json({ message: `${field} is required` });
      }
    }

    const price = Number(body.price);
    const quantity = Number(body.quantity);
    if (Number.isNaN(price) || price < 0) return res.status(400).json({ message: 'Invalid price' });
    if (!Number.isInteger(quantity) || quantity < 0) {
      return res.status(400).json({ message: 'Invalid quantity' });
    }

    const doc = {
      name: String(body.name).trim(),
      description: String(body.description).trim(),
      category: String(body.category).trim(),
      location: String(body.location).trim(),
      price,
      rentalType: String(body.rentalType).trim(),
      quantity,
      condition: String(body.condition).trim(),
      brand: String(body.brand).trim(),
      model: String(body.model).trim(),
      image: String(body.image).trim(),
      terms: String(body.terms).trim(),
      status: 'pending',
      ownerEmail: req.user.email.toLowerCase(),
      ownerName: req.user.name || body.ownerName || '',
      ownerImage: req.user.image || body.ownerImage || '',
      ownerId: req.user.uid || body.ownerId || null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await col('equipment').insertOne(doc);
    res.status(201).json(serializeDoc({ _id: result.insertedId, ...doc }));
  }),
);

app.patch(
  '/api/equipment/:id',
  verifyToken,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid equipment id' });

    const equipment = col('equipment');
    const existing = await equipment.findOne({ _id: id });
    if (!existing) return res.status(404).json({ message: 'Equipment not found' });

    const isAdmin = req.user.role === 'admin';
    const isOwner = existing.ownerEmail === req.user.email.toLowerCase();
    if (!isAdmin && !isOwner) return res.status(403).json({ message: 'Forbidden' });

    const body = req.body || {};
    const updates = { updatedAt: new Date() };
    const allowed = [
      'name',
      'description',
      'category',
      'location',
      'price',
      'rentalType',
      'quantity',
      'condition',
      'brand',
      'model',
      'image',
      'terms',
    ];
    for (const field of allowed) {
      if (body[field] !== undefined) updates[field] = body[field];
    }

    if (updates.price !== undefined) {
      updates.price = Number(updates.price);
      if (!Number.isFinite(updates.price) || updates.price < 0) {
        return res.status(400).json({ message: 'Price must be a positive number' });
      }
    }
    if (updates.quantity !== undefined) {
      updates.quantity = Number(updates.quantity);
      if (!Number.isInteger(updates.quantity) || updates.quantity < 0) {
        return res.status(400).json({ message: 'Quantity must be a whole number' });
      }
    }
    if (
      updates.rentalType !== undefined &&
      !['daily', 'weekly', 'monthly'].includes(updates.rentalType)
    ) {
      return res.status(400).json({ message: 'Invalid rental type' });
    }

    if (isAdmin && body.status && ['pending', 'approved', 'rejected'].includes(body.status)) {
      updates.status = body.status;
    }
    // A rejected listing that the owner edits goes back into the review queue.
    if (!isAdmin && isOwner && existing.status === 'rejected') {
      updates.status = 'pending';
    }

    const result = await equipment.findOneAndUpdate(
      { _id: id },
      { $set: updates },
      { returnDocument: 'after' },
    );
    res.json(serializeDoc(result));
  }),
);

app.patch(
  '/api/equipment/:id/status',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid equipment id' });
    const { status } = req.body || {};
    if (!['pending', 'approved', 'rejected'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }

    const result = await col('equipment').findOneAndUpdate(
      { _id: id },
      { $set: { status, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!result) return res.status(404).json({ message: 'Equipment not found' });
    res.json(serializeDoc(result));
  }),
);

app.delete(
  '/api/equipment/:id',
  verifyToken,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid equipment id' });

    const equipment = col('equipment');
    const existing = await equipment.findOne({ _id: id });
    if (!existing) return res.status(404).json({ message: 'Equipment not found' });

    const isAdmin = req.user.role === 'admin';
    const isOwner = existing.ownerEmail === req.user.email.toLowerCase();
    if (!isAdmin && !isOwner) return res.status(403).json({ message: 'Forbidden' });

    await equipment.deleteOne({ _id: id });
    res.json({ ok: true });
  }),
);

/* -------------------------------------------------------------------------- */
/*                                  Favorites                                 */
/* -------------------------------------------------------------------------- */

app.get(
  '/api/favorites',
  verifyToken,
  verifyRenter,
  asyncHandler(async (req, res) => {
    const favorites = col('favorites');
    const equipment = col('equipment');

    const favs = await favorites
      .find({ userEmail: req.user.email.toLowerCase() })
      .sort({ createdAt: -1 })
      .toArray();

    const ids = favs.map((f) => toObjectId(f.equipmentId)).filter(Boolean);
    const items = ids.length ? await equipment.find({ _id: { $in: ids } }).toArray() : [];
    const byId = new Map(items.map((item) => [item._id.toString(), item]));

    const result = favs.map((fav) => ({
      id: fav._id.toString(),
      equipmentId: fav.equipmentId,
      createdAt: fav.createdAt,
      equipment: byId.get(fav.equipmentId) ? serializeDoc(byId.get(fav.equipmentId)) : null,
    }));

    // Listings deleted by their owner should disappear from favourites too.
    res.json(result.filter((row) => row.equipment));
  }),
);

app.post(
  '/api/favorites',
  verifyToken,
  verifyRenter,
  asyncHandler(async (req, res) => {
    const { equipmentId } = req.body || {};
    const oid = toObjectId(equipmentId);
    if (!oid) return res.status(400).json({ message: 'Invalid equipment id' });

    const item = await col('equipment').findOne({ _id: oid, status: 'approved' });
    if (!item) return res.status(404).json({ message: 'Equipment not found' });

    try {
      await col('favorites').insertOne({
        userEmail: req.user.email.toLowerCase(),
        equipmentId: oid.toString(),
        createdAt: new Date(),
      });
    } catch (err) {
      if (err.code === 11000) {
        return res.json({ ok: true, message: 'Already in favorites' });
      }
      throw err;
    }
    res.status(201).json({ ok: true });
  }),
);

app.delete(
  '/api/favorites/:equipmentId',
  verifyToken,
  verifyRenter,
  asyncHandler(async (req, res) => {
    await col('favorites').deleteOne({
      userEmail: req.user.email.toLowerCase(),
      equipmentId: String(req.params.equipmentId),
    });
    res.json({ ok: true });
  }),
);

/* -------------------------------------------------------------------------- */
/*                                  Bookings                                  */
/* -------------------------------------------------------------------------- */

const BOOKING_STATUSES = ['pending', 'confirmed', 'completed', 'cancelled'];
const OWNER_TRANSITIONS = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

app.get(
  '/api/bookings/my',
  verifyToken,
  verifyRenter,
  asyncHandler(async (req, res) => {
    const items = await col('bookings')
      .find({ customerEmail: req.user.email.toLowerCase() })
      .sort({ createdAt: -1 })
      .toArray();
    res.json(items.map(serializeDoc));
  }),
);

app.get(
  '/api/bookings/owner',
  verifyToken,
  verifyOwner,
  asyncHandler(async (req, res) => {
    const items = await col('bookings')
      .find({ ownerEmail: req.user.email.toLowerCase() })
      .sort({ createdAt: -1 })
      .toArray();
    res.json(items.map(serializeDoc));
  }),
);

app.get(
  '/api/bookings/admin/all',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (_req, res) => {
    const items = await col('bookings').find().sort({ createdAt: -1 }).toArray();
    res.json(items.map(serializeDoc));
  }),
);

app.get(
  '/api/bookings/:id',
  verifyToken,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid booking id' });

    const booking = await col('bookings').findOne({ _id: id });
    if (!booking) return res.status(404).json({ message: 'Booking not found' });

    const isOwner = booking.ownerEmail === req.user.email.toLowerCase();
    const isCustomer = booking.customerEmail === req.user.email.toLowerCase();
    const isAdmin = req.user.role === 'admin';
    if (!isOwner && !isCustomer && !isAdmin) {
      return res.status(403).json({ message: 'Forbidden' });
    }
    res.json(serializeDoc(booking));
  }),
);

app.patch(
  '/api/bookings/:id/status',
  verifyToken,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid booking id' });

    const { status } = req.body || {};
    if (!BOOKING_STATUSES.includes(status)) {
      return res.status(400).json({ message: 'Invalid booking status' });
    }

    const bookings = col('bookings');
    const booking = await bookings.findOne({ _id: id });
    if (!booking) return res.status(404).json({ message: 'Booking not found' });

    const role = req.user.role;
    const isOwner = booking.ownerEmail === req.user.email.toLowerCase();
    const isCustomer = booking.customerEmail === req.user.email.toLowerCase();
    const current = booking.bookingStatus || 'pending';

    if (role === 'admin') {
      // Admins can moderate any booking.
    } else if (role === 'owner' && isOwner) {
      const allowed = OWNER_TRANSITIONS[current] || [];
      if (!allowed.includes(status)) {
        return res
          .status(400)
          .json({ message: `An owner cannot move a ${current} booking to ${status}` });
      }
    } else if (role === 'customer' && isCustomer) {
      if (status !== 'cancelled' || current !== 'pending') {
        return res.status(400).json({ message: 'Customers can only cancel pending bookings' });
      }
    } else {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const result = await bookings.findOneAndUpdate(
      { _id: id },
      {
        $set: {
          bookingStatus: status,
          ...(status === 'cancelled' ? { cancelledBy: role, cancelledAt: new Date() } : {}),
          ...(status === 'completed' ? { completedAt: new Date() } : {}),
          updatedAt: new Date(),
        },
      },
      { returnDocument: 'after' },
    );

    // A paid booking already decremented stock. Return the units to the pool
    // when it is cancelled, guarded so repeated cancellations cannot overstock.
    if (status === 'cancelled' && booking.paymentStatus === 'paid' && !booking.stockRestored) {
      const equipmentId = toObjectId(booking.equipmentId);
      if (equipmentId) {
        await col('equipment').updateOne(
          { _id: equipmentId },
          { $inc: { quantity: booking.quantity }, $set: { updatedAt: new Date() } },
        );
      }
      await bookings.updateOne({ _id: id }, { $set: { stockRestored: true } });
    }

    res.json(serializeDoc(result));
  }),
);

app.delete(
  '/api/bookings/:id',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const id = toObjectId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid booking id' });

    const result = await col('bookings').deleteOne({ _id: id });
    if (!result.deletedCount) return res.status(404).json({ message: 'Booking not found' });
    res.json({ ok: true });
  }),
);

/* -------------------------------------------------------------------------- */
/*                                  Payments                                  */
/* -------------------------------------------------------------------------- */

app.post(
  '/api/payments/create-checkout-session',
  verifyToken,
  verifyRenter,
  asyncHandler(async (req, res) => {
    const { equipmentId, startDate, endDate, quantity, contactNumber, deliveryAddress, notes } =
      req.body || {};
    const oid = toObjectId(equipmentId);
    if (!oid) return res.status(400).json({ message: 'Invalid equipment id' });

    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty < 1) {
      return res.status(400).json({ message: 'Quantity must be at least 1' });
    }
    if (!startDate || !endDate) {
      return res.status(400).json({ message: 'Start and end dates are required' });
    }
    if (!contactNumber || !deliveryAddress) {
      return res.status(400).json({ message: 'Contact number and delivery address are required' });
    }

    const bookings = col('bookings');
    const item = await col('equipment').findOne({ _id: oid });
    if (!item) return res.status(404).json({ message: 'Equipment not found' });
    if (item.status !== 'approved') {
      return res.status(400).json({ message: 'Equipment is not approved for rent' });
    }
    if (item.quantity < qty) {
      return res.status(400).json({ message: 'Requested quantity is not available' });
    }

    const units = rentalUnits(startDate, endDate, item.rentalType);
    if (units <= 0) {
      return res.status(400).json({ message: 'End date must be after start date' });
    }

    // Validated before touching Stripe so a misconfigured key cannot turn a
    // user input error into a confusing 500.
    const stripe = getStripe();

    const totalAmount = Number((item.price * units * qty).toFixed(2));
    if (totalAmount <= 0) {
      return res.status(400).json({ message: 'Invalid total amount' });
    }

    const bookingDoc = {
      equipmentId: oid.toString(),
      equipmentName: item.name,
      equipmentImage: item.image,
      category: item.category,
      ownerId: item.ownerId || null,
      ownerEmail: item.ownerEmail,
      ownerName: item.ownerName || '',
      customerId: req.user.uid || null,
      customerEmail: req.user.email.toLowerCase(),
      customerName: req.user.name || '',
      startDate: new Date(startDate),
      endDate: new Date(endDate),
      quantity: qty,
      contactNumber: String(contactNumber).trim(),
      deliveryAddress: String(deliveryAddress).trim(),
      notes: String(notes || '').trim(),
      rentalUnits: units,
      unitPrice: item.price,
      totalAmount,
      currency: 'usd',
      paymentStatus: 'unpaid',
      bookingStatus: 'pending',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const insert = await bookings.insertOne(bookingDoc);
    const bookingId = insert.insertedId.toString();

    const clientUrl = CLIENT_URLS[0] || 'http://localhost:3000';
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: item.name,
              description: `${item.rentalType} rental • ${units} unit(s) • qty ${qty}`,
              images: item.image ? [item.image] : [],
            },
            unit_amount: Math.round(totalAmount * 100),
          },
          quantity: 1,
        },
      ],
      customer_email: req.user.email,
      metadata: {
        bookingId,
        equipmentId: oid.toString(),
        customerEmail: req.user.email.toLowerCase(),
      },
      success_url: `${clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}&booking_id=${bookingId}`,
      cancel_url: `${clientUrl}/payment/cancelled?booking_id=${bookingId}`,
    });

    await bookings.updateOne(
      { _id: insert.insertedId },
      { $set: { stripeSessionId: session.id, updatedAt: new Date() } },
    );

    res.json({ url: session.url, sessionId: session.id, bookingId });
  }),
);

app.post(
  '/api/payments/confirm',
  verifyToken,
  asyncHandler(async (req, res) => {
    const stripe = getStripe();
    const { sessionId } = req.body || {};
    if (!sessionId) return res.status(400).json({ message: 'sessionId is required' });

    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.payment_status !== 'paid') {
      return res.status(400).json({ message: 'Payment not completed' });
    }

    const oid = toObjectId(session.metadata?.bookingId);
    if (!oid) return res.status(400).json({ message: 'Invalid booking reference' });

    const booking = await col('bookings').findOne({ _id: oid });
    if (!booking) return res.status(404).json({ message: 'Booking not found' });

    const isCustomer = booking.customerEmail === req.user.email.toLowerCase();
    if (!isCustomer && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const result = await finalizePaidSession(session);
    if (!result.ok) return res.status(400).json({ message: result.reason });
    res.json(result);
  }),
);

/**
 * Stripe webhook. Registered above `express.json()` so the raw body is still
 * available for signature verification.
 */
async function stripeWebhook(req, res) {
  let event;
  try {
    const stripe = getStripe();
    const secret = process.env.STRIPE_WEBHOOK_SECRET;

    if (secret) {
      const signature = req.headers['stripe-signature'];
      event = stripe.webhooks.constructEvent(req.body, signature, secret);
    } else if (process.env.NODE_ENV !== 'production') {
      event = JSON.parse(req.body.toString('utf8'));
    } else {
      return res.status(500).json({ message: 'Stripe webhook secret is not configured' });
    }
  } catch (error) {
    return res.status(400).json({ message: `Webhook error: ${error.message}` });
  }

  try {
    if (
      event.type === 'checkout.session.completed' ||
      event.type === 'checkout.session.async_payment_succeeded'
    ) {
      const result = await finalizePaidSession(event.data.object);
      if (!result.ok) console.warn('Stripe webhook could not finalize booking:', result.reason);
    }
    res.json({ received: true });
  } catch (error) {
    console.error('Stripe webhook handling failed:', error);
    res.status(500).json({ message: 'Webhook handler failed' });
  }
}

/* -------------------------------------------------------------------------- */
/*                                  Reviews                                   */
/* -------------------------------------------------------------------------- */

app.get(
  '/api/reviews/equipment/:equipmentId',
  optionalToken,
  asyncHandler(async (req, res) => {
    const oid = toObjectId(req.params.equipmentId);
    if (!oid) return res.status(400).json({ message: 'Invalid equipment id' });

    const reviews = col('reviews');
    const email = req.user?.email?.toLowerCase();

    const items = await reviews
      .find({ equipmentId: oid.toString(), status: { $ne: 'hidden' } })
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray();

    const average = items.length
      ? Number(
          (
            items.reduce((sum, review) => sum + Number(review.rating || 0), 0) / items.length
          ).toFixed(1),
        )
      : 0;

    let canReview = false;
    if (email) {
      const already = items.some((review) => review.userEmail === email);
      if (!already) {
        const completed = await col('bookings').findOne({
          customerEmail: email,
          equipmentId: oid.toString(),
          bookingStatus: 'completed',
        });
        canReview = Boolean(completed);
      }
    }

    res.json({
      items: items.map((review) => ({
        ...serializeDoc(review),
        isMine: Boolean(email && review.userEmail === email),
      })),
      average,
      total: items.length,
      canReview,
    });
  }),
);

app.get(
  '/api/reviews',
  asyncHandler(async (_req, res) => {
    // Read-only: seeding belongs to `npm run seed`. A GET that writes would let
    // any anonymous visitor mutate the database and would race under load.
    const items = await col('reviews')
      .find({ status: { $ne: 'hidden' } })
      .sort({ createdAt: -1 })
      .limit(8)
      .toArray();
    res.json(items.map(serializeDoc));
  }),
);

app.post(
  '/api/reviews',
  verifyToken,
  verifyRenter,
  asyncHandler(async (req, res) => {
    const { rating, comment, equipmentId } = req.body || {};
    const score = Number(rating);

    if (!Number.isInteger(score) || score < 1 || score > 5) {
      return res.status(400).json({ message: 'Rating must be a whole number between 1 and 5' });
    }
    const text = String(comment || '').trim();
    if (text.length < 10) {
      return res.status(400).json({ message: 'Please write at least 10 characters' });
    }
    if (text.length > 600) {
      return res.status(400).json({ message: 'Reviews are limited to 600 characters' });
    }

    const reviews = col('reviews');
    const doc = {
      name: req.user.name || 'Verified renter',
      role: 'Verified renter',
      rating: score,
      comment: text,
      avatar: req.user.image || '',
      userEmail: req.user.email.toLowerCase(),
      equipmentId: null,
      equipmentName: '',
      ownerEmail: '',
      status: 'published',
      createdAt: new Date(),
    };

    if (equipmentId) {
      const oid = toObjectId(equipmentId);
      if (!oid) return res.status(400).json({ message: 'Invalid equipment id' });

      const item = await col('equipment').findOne({ _id: oid });
      if (!item) return res.status(404).json({ message: 'Equipment not found' });

      const rented = await col('bookings').findOne({
        customerEmail: req.user.email.toLowerCase(),
        equipmentId: oid.toString(),
        bookingStatus: 'completed',
      });
      if (!rented) {
        return res.status(403).json({ message: 'You can review equipment after a completed rental' });
      }

      const already = await reviews.findOne({
        userEmail: req.user.email.toLowerCase(),
        equipmentId: oid.toString(),
      });
      if (already) {
        return res.status(400).json({ message: 'You already reviewed this equipment' });
      }

      doc.equipmentId = oid.toString();
      doc.equipmentName = item.name;
      doc.ownerEmail = item.ownerEmail || '';
      doc.bookingId = rented._id.toString();
    } else {
      // Site-wide feedback still has to come from a verified renter.
      const rentedAnywhere = await col('bookings').findOne({
        customerEmail: req.user.email.toLowerCase(),
        bookingStatus: 'completed',
      });
      if (!rentedAnywhere) {
        return res.status(403).json({ message: 'You can review after a completed rental' });
      }
      doc.bookingId = rentedAnywhere._id.toString();
    }

    let result;
    try {
      result = await reviews.insertOne(doc);
    } catch (error) {
      if (error?.code === 11000) {
        return res.status(400).json({ message: 'You already reviewed this equipment' });
      }
      throw error;
    }
    res.status(201).json(serializeDoc({ _id: result.insertedId, ...doc }));
  }),
);

/* -------------------------------------------------------------------------- */
/*                                  Analytics                                 */
/* -------------------------------------------------------------------------- */

app.get(
  '/api/analytics/admin',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (_req, res) => {
    const users = col('users');
    const equipment = col('equipment');
    const bookings = col('bookings');
    const payments = col('payments');

    const [
      totalUsers,
      totalEquipment,
      totalBookings,
      pendingApprovals,
      completedRentals,
      totalCustomers,
      totalOwners,
      revenueAgg,
      monthlyBookings,
    ] = await Promise.all([
      users.countDocuments(),
      equipment.countDocuments(),
      bookings.countDocuments(),
      equipment.countDocuments({ status: 'pending' }),
      bookings.countDocuments({ bookingStatus: 'completed' }),
      users.countDocuments({ role: { $in: ['customer', null] } }),
      users.countDocuments({ role: 'owner' }),
      payments
        .aggregate([{ $match: { status: 'paid' } }, { $group: { _id: null, total: { $sum: '$amount' } } }])
        .toArray(),
      bookings
        .aggregate([
          {
            $group: {
              _id: { year: { $year: '$createdAt' }, month: { $month: '$createdAt' } },
              count: { $sum: 1 },
              revenue: {
                $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$totalAmount', 0] },
              },
            },
          },
          { $sort: { '_id.year': -1, '_id.month': -1 } },
          { $limit: 12 },
          { $sort: { '_id.year': 1, '_id.month': 1 } },
        ])
        .toArray(),
    ]);

    res.json({
      totalUsers,
      totalEquipment,
      totalBookings,
      pendingApprovals,
      completedRentals,
      totalCustomers,
      totalOwners,
      totalRevenue: revenueAgg[0]?.total || 0,
      monthlyBookings: monthlyBookings.map((m) => ({
        month: `${m._id.year}-${String(m._id.month).padStart(2, '0')}`,
        bookings: m.count,
        revenue: m.revenue,
      })),
    });
  }),
);

app.get(
  '/api/analytics/owner',
  verifyToken,
  verifyOwner,
  asyncHandler(async (req, res) => {
    const email = req.user.email.toLowerCase();
    const equipment = col('equipment');
    const bookings = col('bookings');
    const payments = col('payments');

    const [
      totalListedEquipment,
      totalBookings,
      pendingRequests,
      completedRentals,
      earningsAgg,
      monthlyEarnings,
    ] = await Promise.all([
      equipment.countDocuments({ ownerEmail: email }),
      bookings.countDocuments({ ownerEmail: email }),
      bookings.countDocuments({ ownerEmail: email, bookingStatus: 'pending' }),
      bookings.countDocuments({
        ownerEmail: email,
        bookingStatus: { $in: ['confirmed', 'completed'] },
      }),
      payments
        .aggregate([
          { $match: { ownerEmail: email, status: 'paid' } },
          { $group: { _id: null, total: { $sum: '$amount' } } },
        ])
        .toArray(),
      payments
        .aggregate([
          { $match: { ownerEmail: email, status: 'paid' } },
          {
            $group: {
              _id: { year: { $year: '$createdAt' }, month: { $month: '$createdAt' } },
              earnings: { $sum: '$amount' },
              bookings: { $sum: 1 },
            },
          },
          { $sort: { '_id.year': -1, '_id.month': -1 } },
          { $limit: 12 },
          { $sort: { '_id.year': 1, '_id.month': 1 } },
        ])
        .toArray(),
    ]);

    res.json({
      totalListedEquipment,
      totalBookings,
      pendingRequests,
      completedRentals,
      totalEarnings: earningsAgg[0]?.total || 0,
      monthlyEarnings: monthlyEarnings.map((m) => ({
        month: `${m._id.year}-${String(m._id.month).padStart(2, '0')}`,
        earnings: m.earnings,
        bookings: m.bookings,
      })),
    });
  }),
);

/* -------------------------------------------------------------------------- */
/*                                 Boot & exit                                */
/* -------------------------------------------------------------------------- */

app.use(notFound);
app.use(errorHandler);

/**
 * Only start listening when this file is executed directly. Keeping the boot
 * behind this check means the unit tests can import the helpers below without
 * opening a port or requiring a live database.
 */
export async function startServer() {
  try {
    await connectToMongoDB();
  } catch (error) {
    // The server still starts so `/health` can report the database as
    // unavailable instead of the platform seeing a crashed process.
    console.error('Initial MongoDB connection failed:', error.message);
  }

  const server = app.listen(PORT, () => {
    console.log(`Equipment Rental API listening on port ${PORT}`);
  });

  const shutdown = (signal) => {
    console.log(`${signal} received — closing server.`);
    const forceExit = setTimeout(() => process.exit(1), 10000);
    forceExit.unref();

    server.close(async () => {
      try {
        await client.close();
      } finally {
        process.exit(0);
      }
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return server;
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  startServer();
}

export {
  app,
  buildEquipmentQuery,
  buildSort,
  buildUserQuery,
  escapeRegex,
  serializeDoc,
  toObjectId,
  asyncHandler,
  rentalUnits,
  BOOKING_STATUSES,
  OWNER_TRANSITIONS,
};

export default app;
