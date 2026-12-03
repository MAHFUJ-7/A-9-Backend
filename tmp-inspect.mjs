import { MongoClient } from "mongodb";

const client = new MongoClient("mongodb://127.0.0.1:27017");
await client.connect();
const db = client.db("equipment-rental");

const completed = await db
  .collection("bookings")
  .find({ customerEmail: "customer@rentforge.io" })
  .project({ equipmentId: 1, equipmentName: 1, bookingStatus: 1, customerEmail: 1 })
  .toArray();
console.log("customer bookings:", JSON.stringify(completed, null, 1));

const admin = await db.collection("users").findOne({ email: "admin@rentforge.io" });
console.log("admin id:", admin._id, "role:", admin.role);

const reviews = await db.collection("reviews").find({}).project({ userEmail: 1, equipmentId: 1, rating: 1 }).toArray();
console.log("reviews:", JSON.stringify(reviews, null, 1));

await client.close();
