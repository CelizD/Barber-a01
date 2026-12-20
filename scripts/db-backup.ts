import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { db, pool } from "../src/db";
import {
  appointments,
  barbers,
  branches,
  clients,
  inventoryProducts,
  posSales,
  reviews,
  saasInvoices,
  saasSubscriptions,
  services,
  tenants,
} from "../src/db/schema";
import { encryptSensitive } from "../src/lib/security/crypto";

async function runBackup() {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = path.resolve(process.cwd(), "backups");
  mkdirSync(outDir, { recursive: true });

  const snapshot = {
    createdAt: new Date().toISOString(),
    tenants: await db.select().from(tenants),
    branches: await db.select().from(branches),
    barbers: await db.select().from(barbers),
    services: await db.select().from(services),
    clients: await db.select().from(clients),
    appointments: await db.select().from(appointments),
    reviews: await db.select().from(reviews),
    posSales: await db.select().from(posSales),
    inventoryProducts: await db.select().from(inventoryProducts),
    saasSubscriptions: await db.select().from(saasSubscriptions),
    saasInvoices: await db.select().from(saasInvoices),
  };

  const encrypted = encryptSensitive(JSON.stringify(snapshot));
  const outPath = path.join(outDir, `vorantheus-backup-${timestamp}.enc`);
  writeFileSync(outPath, encrypted, "utf8");
  console.log(`[db:backup] Encrypted AES-256-GCM backup written to ${outPath}`);
}

runBackup()
  .catch((err) => {
    console.error("[db:backup] failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end();
  });
