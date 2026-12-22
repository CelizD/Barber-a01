import { eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import { requireDemoSeedDatabase } from "./demo-seed-safety";
import {
  barbers,
  branches,
  clients,
  inventoryMovements,
  inventoryProducts,
  posSales,
  tenants,
  users,
} from "../src/db/schema";

async function seedPhase2() {
  await requireDemoSeedDatabase(pool);
  console.log("[db:seed:phase2] Seeding Phase 2 inventory and sample POS sales...");

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.slug, "vorantheus-club"))
    .limit(1);

  if (!tenant) {
    console.log("[db:seed:phase2] Flagship tenant not found. Run pnpm db:seed first.");
    return;
  }

  const existingProducts = await db
    .select({ id: inventoryProducts.id })
    .from(inventoryProducts)
    .where(eq(inventoryProducts.tenantId, tenant.id))
    .limit(1);

  if (existingProducts.length > 0) {
    console.log("[db:seed:phase2] Phase 2 data already seeded. Skipping.");
    return;
  }

  const [owner] = await db
    .select()
    .from(users)
    .where(eq(users.email, "owner@vorantheus.com"))
    .limit(1);

  const [branch] = await db
    .select()
    .from(branches)
    .where(eq(branches.tenantId, tenant.id))
    .limit(1);

  const tenantBarbers = await db
    .select()
    .from(barbers)
    .where(eq(barbers.tenantId, tenant.id));

  const tenantClients = await db
    .select()
    .from(clients)
    .where(eq(clients.tenantId, tenant.id));

  const products = await db
    .insert(inventoryProducts)
    .values([
      {
        tenantId: tenant.id,
        sku: "VR-POM-01",
        name: "Pomada Mate Obsidian 100g",
        category: "Styling",
        priceCents: 38000,
        costCents: 14000,
        stockQuantity: 18,
        lowStockThreshold: 5,
      },
      {
        tenantId: tenant.id,
        sku: "VR-OIL-02",
        name: "Aceite Botánico para Barba 50ml",
        category: "Barba",
        priceCents: 42000,
        costCents: 16500,
        stockQuantity: 3, // Low stock alert active!
        lowStockThreshold: 5,
      },
      {
        tenantId: tenant.id,
        sku: "VR-SHP-03",
        name: "Shampoo Carbón Activado 250ml",
        category: "Cuidado Capilar",
        priceCents: 34000,
        costCents: 12000,
        stockQuantity: 12,
        lowStockThreshold: 4,
      },
      {
        tenantId: tenant.id,
        sku: "VR-BLD-04",
        name: "Aftershave Bálsamo Cedro & Ámbar",
        category: "Barba",
        priceCents: 36000,
        costCents: 13000,
        stockQuantity: 2, // Low stock alert active!
        lowStockThreshold: 4,
      },
    ])
    .returning();

  for (const prod of products) {
    await db.insert(inventoryMovements).values({
      tenantId: tenant.id,
      productId: prod.id,
      type: "RESTOCK",
      quantityDelta: prod.stockQuantity,
      stockAfter: prod.stockQuantity,
      reason: "Inventario inicial",
      actorUserId: owner?.id ?? null,
    });
  }

  // Seed 2 recent POS sales today so daily sales & cash register close work out of the box
  if (tenantBarbers[0] && tenantClients[0]) {
    const b1 = tenantBarbers[0];
    const svc1 = 68000;
    const tip1 = 12000;
    await db.insert(posSales).values({
      tenantId: tenant.id,
      branchId: branch?.id ?? null,
      barberId: b1.id,
      clientId: tenantClients[0].id,
      paymentMethod: "CARD",
      paymentStatus: "PAID",
      serviceSubtotalCents: svc1,
      productsSubtotalCents: 0,
      tipCents: tip1,
      totalCents: svc1 + tip1,
      commissionRateSnapshot: b1.commissionRate,
      commissionCents: Math.round((svc1 * b1.commissionRate) / 100),
      notes: "Cobro Skin Fade + Perfilado de Barba",
      cashierUserId: owner?.id ?? null,
    });
  }

  if (tenantBarbers[1] && tenantClients[1]) {
    const b2 = tenantBarbers[1];
    const svc2 = 45000;
    const tip2 = 8000;
    await db.insert(posSales).values({
      tenantId: tenant.id,
      branchId: branch?.id ?? null,
      barberId: b2.id,
      clientId: tenantClients[1].id,
      paymentMethod: "CASH",
      paymentStatus: "PAID",
      serviceSubtotalCents: svc2,
      productsSubtotalCents: 0,
      tipCents: tip2,
      totalCents: svc2 + tip2,
      commissionRateSnapshot: b2.commissionRate,
      commissionCents: Math.round((svc2 * b2.commissionRate) / 100),
      notes: "Cobro Corte Signature",
      cashierUserId: owner?.id ?? null,
    });
  }

  console.log("[db:seed:phase2] Done.");
}

seedPhase2()
  .catch((err) => {
    console.error("[db:seed:phase2] failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end();
  });
