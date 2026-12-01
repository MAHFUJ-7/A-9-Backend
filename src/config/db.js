import { MongoClient, ServerApiVersion } from "mongodb";

const uri = process.env.MONGODB_URI;
const dbName = process.env.DB_NAME || "equipment-rental";

if (!uri) {
  console.warn("MONGODB_URI is not set. Database operations will fail until configured.");
}

const client = new MongoClient(uri || "mongodb://localhost:27017", {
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
  await db.collection("users").createIndex({ email: 1 }, { unique: true });
  await db.collection("favorites").createIndex({ userId: 1, equipmentId: 1 }, { unique: true });
  await db.collection("equipment").createIndex({ name: "text", category: "text", location: "text" });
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
