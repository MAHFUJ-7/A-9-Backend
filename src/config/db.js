import { MongoClient, ServerApiVersion } from "mongodb";

const uri = process.env.MONGODB_URI;
const dbName = process.env.DB_NAME || "equipment-rental";

if (!uri) {
  console.warn("MONGODB_URI is not set. Database operations will fail until configured.");
}

const client = new MongoClient(uri || "mongodb://localhost:27017", {
  serverSelectionTimeoutMS: 8000,
  serverApi: {
    version: ServerApiVersion.v1,
    strict: false,
    deprecationErrors: true,
  },
});

let db;

export async function connectDB() {
  if (db) return db;
  await client.connect();
  db = client.db(dbName);
  // Better Auth owns the users collection indexes (it creates a unique email
  // index during setup), so the API must not add a competing index here.
  const favorites = db.collection("favorites");
  // Earlier builds indexed favorites by `userId` while the API stores
  // `userEmail`. Drop that index so it cannot block multiple users from
  // saving the same piece of equipment.
  try {
    await favorites.dropIndex("userId_1_equipmentId_1");
  } catch {
    // The legacy index does not exist on fresh databases.
  }
  await favorites.createIndex({ userEmail: 1, equipmentId: 1 }, { unique: true });
  await favorites.createIndex({ userEmail: 1, createdAt: -1 });
  await db.collection("equipment").createIndex({ name: "text", category: "text", location: "text" });
  await db.collection("equipment").createIndex({ status: 1, createdAt: -1 });
  await db.collection("equipment").createIndex({ ownerEmail: 1, createdAt: -1 });
  await db.collection("bookings").createIndex({ customerEmail: 1, createdAt: -1 });
  await db.collection("bookings").createIndex({ ownerEmail: 1, createdAt: -1 });
  await db.collection("bookings").createIndex({ equipmentId: 1, startDate: -1 });
  await db.collection("payments").createIndex({ stripeSessionId: 1 }, { unique: true, sparse: true });
  await db.collection("reviews").createIndex({ createdAt: -1 });
  await db.collection("reviews").createIndex({ equipmentId: 1, createdAt: -1 });
  try {
    await db.collection("reviews").createIndex(
      { userEmail: 1, equipmentId: 1 },
      { unique: true, sparse: true },
    );
  } catch {
    // Existing demo data may predate the one-review-per-renter rule.
  }
  console.log(`Connected to MongoDB database: ${dbName}`);
  return db;
}

export function getDB() {
  if (!db) throw new Error("Database not connected. Call connectDB() first.");
  return db;
}

export function getClient() {
  return client;
}

export function collections() {
  const database = getDB();
  return {
    users: database.collection("users"),
    equipment: database.collection("equipment"),
    bookings: database.collection("bookings"),
    payments: database.collection("payments"),
    favorites: database.collection("favorites"),
    reviews: database.collection("reviews"),
  };
}
