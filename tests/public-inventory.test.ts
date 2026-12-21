import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { expect, it } from "vitest";
import { db } from "@/db";
import { inventoryProducts, tenants } from "@/db/schema";
import { listPublicInventory } from "@/modules/inventory/service";

it("publishes only active in-stock products from the selected barbería, never costs", async () => {
  const tag = randomUUID();
  const [shop, other] = await db.insert(tenants).values([
    { name: "Catalog shop", slug: "catalog-" + tag },
    { name: "Other shop", slug: "other-" + tag },
  ]).returning();
  try {
    await db.insert(inventoryProducts).values([
      { tenantId: shop.id, name: "Cera", priceCents: 15000, costCents: 5000, stockQuantity: 2 },
      { tenantId: shop.id, name: "Gel", priceCents: 10000, stockQuantity: 0 },
      { tenantId: shop.id, name: "Peine", priceCents: 5000, stockQuantity: 1, isActive: false },
      { tenantId: other.id, name: "Otro", priceCents: 15000, stockQuantity: 3 },
    ]);
    const rows = await listPublicInventory(shop.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "Cera", priceCents: 15000 });
    expect(rows[0]).not.toHaveProperty("costCents");
    expect(rows[0]).not.toHaveProperty("stockQuantity");
  } finally {
    await db.delete(inventoryProducts).where(inArray(inventoryProducts.tenantId, [shop.id, other.id]));
    await db.delete(tenants).where(eq(tenants.id, shop.id));
    await db.delete(tenants).where(eq(tenants.id, other.id));
  }
});
