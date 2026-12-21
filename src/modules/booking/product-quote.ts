import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { inventoryProducts, tenants } from "@/db/schema";

export const productQuoteSchema = z.object({
  items: z.array(z.object({
    productId: z.string().uuid(),
    quantity: z.number().int().min(1).max(20),
  }).strict()).min(1).max(20),
}).strict();

export class ProductQuoteError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

export function normalizeProductQuote(input: unknown) {
  const parsed = productQuoteSchema.safeParse(input);
  if (!parsed.success) throw new ProductQuoteError("Selección de productos inválida", 400);
  const grouped = new Map<string, number>();
  for (const item of parsed.data.items) {
    const id = item.productId.toLowerCase();
    const count = (grouped.get(id) ?? 0) + item.quantity;
    if (count > 20) throw new ProductQuoteError("Cantidad máxima por producto: 20", 400);
    grouped.set(id, count);
  }
  return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([productId, quantity]) => ({ productId, quantity }));
}

/** Prices are authoritative at quote time, not guaranteed until checkout reserves inventory.
 * Read only: no payment links, stock mutations, order creation or loyalty changes. */
export async function quoteBookingProducts(slug: string, input: unknown) {
  const items = normalizeProductQuote(input);
  const [tenant] = await db.select({ id: tenants.id, currency: tenants.currency })
    .from(tenants).where(and(eq(tenants.slug, slug), eq(tenants.status, "ACTIVE"))).limit(1);
  if (!tenant) throw new ProductQuoteError("Barbería no disponible", 404);
  const products = await db.select({
    id: inventoryProducts.id,
    name: inventoryProducts.name,
    priceCents: inventoryProducts.priceCents,
    stockQuantity: inventoryProducts.stockQuantity,
  }).from(inventoryProducts).where(and(
    eq(inventoryProducts.tenantId, tenant.id),
    eq(inventoryProducts.isActive, true),
    inArray(inventoryProducts.id, items.map(item => item.productId)),
  ));
  const byId = new Map(products.map(product => [product.id, product]));
  let totalCents = 0;
  const lines = items.map(item => {
    const product = byId.get(item.productId);
    // Identical response for foreign, inactive, missing, or insufficient stock.
    if (!product || product.stockQuantity < item.quantity || product.priceCents <= 0) {
      throw new ProductQuoteError("Uno o más productos no están disponibles", 409);
    }
    const lineTotalCents = product.priceCents * item.quantity;
    totalCents += lineTotalCents;
    if (!Number.isSafeInteger(lineTotalCents) || !Number.isSafeInteger(totalCents) || totalCents > 2147483647) {
      throw new ProductQuoteError("Importe fuera de los límites permitidos", 400);
    }
    return { productId: product.id, name: product.name, quantity: item.quantity,
      unitPriceCents: product.priceCents, lineTotalCents };
  });
  return { currency: tenant.currency.toUpperCase(), totalCents, items: lines, reservesStock: false as const };
}
