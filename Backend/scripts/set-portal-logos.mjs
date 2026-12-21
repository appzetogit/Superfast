// One-off: point portals.restaurant / portals.delivery logos at the files in Frontend/public.
import fs from "fs";
import path from "path";
import mongoose from "mongoose";
import dotenv from "dotenv";
dotenv.config();

const settings = mongoose.connection;
await mongoose.connect(process.env.MONGODB_URI);
const col = mongoose.connection.collection("common_global_settings");
const doc = await col.findOne({});
if (!doc) throw new Error("No settings document found");

const backupDir = path.resolve("../../category-merge-backups");
fs.mkdirSync(backupDir, { recursive: true });
const backupFile = path.join(backupDir, `portal-logos-backup-${Date.now()}.json`);
fs.writeFileSync(backupFile, JSON.stringify({ _id: doc._id, portals: doc.portals ?? null }, null, 2));
console.log("backup:", backupFile);

await col.updateOne(
  { _id: doc._id },
  {
    $set: {
      "portals.restaurant.logo.url": "/logo-restaurant.webp",
      "portals.restaurant.logo.publicId": "",
      "portals.delivery.logo.url": "/logo-delivery.webp",
      "portals.delivery.logo.publicId": "",
    },
  }
);
const after = await col.findOne({ _id: doc._id }, { projection: { portals: 1 } });
console.log(JSON.stringify(after.portals, null, 2));
await mongoose.disconnect();
