import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { expect, it } from "vitest";
import { db } from "@/db";
import { inventoryProducts, tenants } from "@/db/schema";
import { normalizeProductQuote, quoteBookingProducts } from "@/modules/booking/product-quote";

it("rejects supplied prices, oversized or invalid quantities, and duplicate quantity overflow", () => {
  const productId = randomUUID();
  expect(() => normalizeProductQuote({ items: [{ productId, quantity: 1, priceCents: 1 }] })).toThrow();
  expect(() => normalizeProductQuote({ items: [{ productId, quantity: -1 }] })).toThrow();
  expect(() => normalizeProductQuote({ items: [{ productId, quantity: 15 }, { productId, quantity: 6 }] })).toThrow();
  expect(normalizeProductQuote({ items: [{ productId, quantity: 2 }, { productId, quantity: 3 }] })).toEqual([{ productId, quantity: 5 }]);
});

it("prices only the selected active shop's available inventory without reserving stock", async () => {
  const tag = randomUUID();
  const [shop, other] = await db.insert(tenants).values([
    { name: "Quote", slug: "quote-" + tag, currency: "MXN" },
    { name: "Other", slug: "other-quote-" + tag },
  ]).returning();
  try {
    const [wax, foreign, inactive, soldOut] = await db.insert(inventoryProducts).values([
      { tenantId: shop.id, name: "Cera", priceCents: 12950, costCents: 100, stockQuantity: 3 },
      { tenantId: other.id, name: "Gel", priceCents: 12000, stockQuantity: 2 },
      { tenantId: shop.id, name: "Peine", priceCents: 1000, stockQuantity: 2, isActive: false },
      { tenantId: shop.id, name: "Pomada", priceCents: 2000, stockQuantity: 0 },
    ]).returning();
    const quote = await quoteBookingProducts(shop.slug, { items: [{ productId: wax.id, quantity: 2 }] });
    expect(quote).toEqual({ currency: "MXN", totalCents: 25900, reservesStock: false,
      items: [{ productId: wax.id, name: "Cera", quantity: 2, unitPriceCents: 12950, lineTotalCents: 25900 }] });
    for (const p of [foreign, inactive, soldOut]) {
      await expect(quoteBookingProducts(shop.slug, { items: [{ productId: p.id, quantity: 1 }] })).rejects.toMatchObject({ status: 409 });
    }
    await expect(quoteBookingProducts(shop.slug, { items: [{ productId: wax.id, quantity: 4 }] })).rejects.toMatchObject({ status: 409 });
    const [after] = await db.select().from(inventoryProducts).where(eq(inventoryProducts.id, wax.id));
    expect(after.stockQuantity).toBe(3);
    await db.update(tenants).set({ status: "SUSPENDED" }).where(eq(tenants.id, shop.id));
    await expect(quoteBookingProducts(shop.slug, { items: [{ productId: wax.id, quantity: 1 }] })).rejects.toMatchObject({ status: 404 });
  } finally {
    await db.delete(inventoryProducts).where(inArray(inventoryProducts.tenantId, [shop.id, other.id]));
    await db.delete(tenants).where(inArray(tenants.id, [shop.id, other.id]));
  }
});
