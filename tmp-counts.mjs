import { MongoClient } from "mongodb";

const client = new MongoClient("mongodb://127.0.0.1:27017");
await client.connect();
const db = client.db("equipment-rental");
const names = ["users", "equipment", "bookings", "payments", "favorites", "reviews"];
const counts = {};
for (const n of names) counts[n] = await db.collection(n).countDocuments();
console.log(JSON.stringify(counts));
await client.close();
