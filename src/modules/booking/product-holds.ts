import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { appointments, bookingProductHoldItems, bookingProductHolds, inventoryMovements, inventoryProducts, posSaleItems, posSales, tenants } from "@/db/schema";
import { normalizeProductQuote, productQuoteSchema, ProductQuoteError } from "./product-quote";

const inputSchema = productQuoteSchema.extend({
  requestId: z.string().uuid(),
  expectedTotalCents: z.number().int().positive().max(2147483647),
  currency: z.string().regex(/^[A-Z]{3}$/),
}).strict();

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export function parseProductHold(input: unknown) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new ProductQuoteError("Solicitud de reserva inválida", 400);
  const { requestId, expectedTotalCents, currency } = parsed.data;
  const items = normalizeProductQuote({ items: parsed.data.items });
  const requestHash = createHash("sha256").update(JSON.stringify({ items, expectedTotalCents, currency })).digest("hex");
  return { requestId, expectedTotalCents, currency, items, requestHash };
}

/** Internal staging: do not expose before the payment lifecycle is implemented.
 * No payment, POS sale, appointment status or loyalty changes are made. */
export async function reserveBookingProducts(slug: string, manageToken: string, input: unknown) {
  const request = parseProductHold(input);
  return db.transaction(async tx => {
    // Same tenant-before-product lock order as POS. Serialize inventory reservations per shop.
    const [shop] = await tx.select().from(tenants).where(and(eq(tenants.slug, slug), eq(tenants.status, "ACTIVE"))).for("update");
    if (!shop) throw new ProductQuoteError("Barbería no disponible", 404);
    const [appointment] = await tx.select().from(appointments).where(and(eq(appointments.tenantId, shop.id), eq(appointments.manageToken, manageToken))).for("update");
    if (!appointment) throw new ProductQuoteError("Cita no disponible", 404);
    const [prior] = await tx.select().from(bookingProductHolds).where(and(eq(bookingProductHolds.appointmentId, appointment.id), eq(bookingProductHolds.requestId, request.requestId)));
    if (prior) {
      if (prior.requestHash !== request.requestHash) throw new ProductQuoteError("Solicitud ya utilizada con otros productos", 409);
      return prior;
    }
    const now = new Date();
    if (!["PENDING", "CONFIRMED"].includes(appointment.status) || appointment.startsAt <= now) throw new ProductQuoteError("Cita no disponible para reservar productos", 409);
    const [current] = await tx.select().from(bookingProductHolds).where(and(eq(bookingProductHolds.appointmentId, appointment.id), inArray(bookingProductHolds.state, ["HELD", "CHECKOUT"]))).for("update");
    if (current) {
      if (current.state === "CHECKOUT") {
        const [sale] = await tx.select({ status: posSales.paymentStatus }).from(posSales)
          .where(and(eq(posSales.id, current.saleId!), eq(posSales.tenantId, shop.id)));
        if (sale?.status !== "CANCELLED") throw new ProductQuoteError("Ya existe una selección reservada para esta cita", 409);
        // Existing verified POS cancellation has already restored stock.
        await tx.update(bookingProductHolds).set({ state: "CLOSED" }).where(eq(bookingProductHolds.id, current.id));
      } else {
        if (current.expiresAt > now) throw new ProductQuoteError("Ya existe una selección reservada para esta cita", 409);
        await releaseLocked(tx, current);
      }
    }
    const products = await tx.select().from(inventoryProducts).where(and(
      eq(inventoryProducts.tenantId, shop.id), eq(inventoryProducts.isActive, true),
      inArray(inventoryProducts.id, request.items.map(i => i.productId)),
    )).orderBy(asc(inventoryProducts.id)).for("update");
    const lines = request.items.map(item => {
      const product = products.find(p => p.id === item.productId);
      if (!product || product.stockQuantity < item.quantity || product.priceCents <= 0) throw new ProductQuoteError("Uno o más productos no están disponibles", 409);
      return { product, quantity: item.quantity };
    });
    const total = lines.reduce((sum, line) => sum + line.quantity * line.product.priceCents, 0);
    if (total !== request.expectedTotalCents || shop.currency.toUpperCase() !== request.currency) throw new ProductQuoteError("El precio cambió. Vuelve a cotizar", 409);
    const [hold] = await tx.insert(bookingProductHolds).values({
      tenantId: shop.id, appointmentId: appointment.id, requestId: request.requestId,
      requestHash: request.requestHash, currency: request.currency, totalCents: total,
      expiresAt: new Date(Math.min(now.getTime() + 15 * 60_000, appointment.startsAt.getTime())),
    }).returning();
    for (const { product, quantity } of lines) {
      await tx.insert(bookingProductHoldItems).values({ holdId: hold.id, productId: product.id, productName: product.name, quantity, unitPriceCents: product.priceCents });
      const stockAfter = product.stockQuantity - quantity;
      await tx.update(inventoryProducts).set({ stockQuantity: stockAfter, updatedAt: now }).where(and(eq(inventoryProducts.id, product.id), eq(inventoryProducts.tenantId, shop.id)));
      await tx.insert(inventoryMovements).values({ tenantId: shop.id, productId: product.id, type: "ADJUSTMENT", quantityDelta: -quantity, stockAfter, reason: "Reserva temporal " + hold.id });
    }
    return hold;
  });
}

async function releaseLocked(tx: Tx, hold: typeof bookingProductHolds.$inferSelect) {
  if (hold.state !== "HELD" || hold.saleId) throw new Error("Checkout inventory cannot be automatically released");
  const lines = await tx.select().from(bookingProductHoldItems).where(eq(bookingProductHoldItems.holdId, hold.id)).orderBy(asc(bookingProductHoldItems.productId));
  for (const line of lines) {
    const [product] = await tx.select().from(inventoryProducts).where(and(eq(inventoryProducts.id, line.productId), eq(inventoryProducts.tenantId, hold.tenantId))).for("update");
    if (!product) throw new Error("Inconsistent booking product hold");
    const stockAfter = product.stockQuantity + line.quantity;
    await tx.update(inventoryProducts).set({ stockQuantity: stockAfter, updatedAt: new Date() }).where(and(eq(inventoryProducts.id, product.id), eq(inventoryProducts.tenantId, hold.tenantId)));
    await tx.insert(inventoryMovements).values({ tenantId: hold.tenantId, productId: product.id, type: "RESTOCK", quantityDelta: line.quantity, stockAfter, reason: "Liberación reserva " + hold.id });
  }
  await tx.update(bookingProductHolds).set({ state: "RELEASED", releasedAt: new Date() }).where(eq(bookingProductHolds.id, hold.id));
}

/** Only unpaid holds with no provider interaction can be released this way. */
export async function releaseExpiredBookingProductHolds(now = new Date()) {
  const expired = await db.select({ id: bookingProductHolds.id, tenantId: bookingProductHolds.tenantId }).from(bookingProductHolds)
    .where(and(eq(bookingProductHolds.state, "HELD"), lte(bookingProductHolds.expiresAt, now))).limit(100);
  let released = 0;
  for (const row of expired) {
    const changed = await db.transaction(async tx => {
      await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, row.tenantId)).for("update");
      const [hold] = await tx.select().from(bookingProductHolds).where(and(eq(bookingProductHolds.id, row.id), eq(bookingProductHolds.state, "HELD"), lte(bookingProductHolds.expiresAt, now))).for("update");
      if (!hold) return false;
      await releaseLocked(tx, hold);
      return true;
    });
    if (changed) released++;
  }
  return released;
}


/**
 * Internal staging only. Create a standalone pending POS sale using stock already
 * deducted by the hold. An external checkout must never be requested before the
 * transaction commits. No URL or provider request is created here.
 */
export async function stageBookingProductCheckout(slug: string, manageToken: string, holdId: string) {
  if (!z.string().uuid().safeParse(holdId).success) throw new ProductQuoteError("Reserva inválida", 400);
  return db.transaction(async tx => {
    const [shop] = await tx.select().from(tenants)
      .where(and(eq(tenants.slug, slug), eq(tenants.status, "ACTIVE"))).for("update");
    if (!shop) throw new ProductQuoteError("Barbería no disponible", 404);
    const [appointment] = await tx.select().from(appointments)
      .where(and(eq(appointments.tenantId, shop.id), eq(appointments.manageToken, manageToken))).for("update");
    if (!appointment) throw new ProductQuoteError("Cita no disponible", 404);
    const [hold] = await tx.select().from(bookingProductHolds)
      .where(and(eq(bookingProductHolds.id, holdId), eq(bookingProductHolds.tenantId, shop.id), eq(bookingProductHolds.appointmentId, appointment.id))).for("update");
    if (!hold) throw new ProductQuoteError("Reserva no disponible", 404);
    // Replays return the durable ID, not permission to call the provider again.
    if (hold.state === "CHECKOUT" && hold.saleId) return { saleId: hold.saleId, created: false };
    const now = new Date();
    if (hold.state !== "HELD" || hold.expiresAt <= now || !["PENDING", "CONFIRMED"].includes(appointment.status) || appointment.startsAt <= now) {
      throw new ProductQuoteError("La reserva ya no admite pago", 409);
    }
    if (shop.currency.toUpperCase() !== hold.currency) throw new ProductQuoteError("La moneda cambió; vuelve a cotizar", 409);
    const lines = await tx.select().from(bookingProductHoldItems).where(eq(bookingProductHoldItems.holdId, hold.id));
    if (lines.length) {
      const scopedProducts = await tx.select({ id: inventoryProducts.id }).from(inventoryProducts)
        .where(and(eq(inventoryProducts.tenantId, shop.id), inArray(inventoryProducts.id, lines.map(line => line.productId))));
      if (scopedProducts.length !== lines.length) throw new ProductQuoteError("Reserva inconsistente", 409);
    }
    if (!lines.length || lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0) !== hold.totalCents) throw new ProductQuoteError("Reserva inconsistente", 409);
    // Never assign appointmentId on the sale: the service, deposit, commissions
    // and loyalty visit are independent of the product purchase.
    const [sale] = await tx.insert(posSales).values({
      tenantId: shop.id, branchId: appointment.branchId, clientId: appointment.clientId,
      paymentMethod: "PAYMENT_LINK", paymentStatus: "PENDING_LINK",
      productsSubtotalCents: hold.totalCents, totalCents: hold.totalCents,
      notes: "Productos de reserva online " + hold.id,
    }).returning({ id: posSales.id });
    await tx.insert(posSaleItems).values(lines.map(line => ({
      tenantId: shop.id, saleId: sale.id, productId: line.productId,
      productNameSnapshot: line.productName, quantity: line.quantity,
      unitPriceCents: line.unitPriceCents, lineTotalCents: line.unitPriceCents * line.quantity,
    })));
    // Transfer the original allocation to the sale journal. Existing verified POS
    // cancellation can now reconcile each original SALE movement and restore it once.
    for (const line of lines) {
      const moved = await tx.update(inventoryMovements).set({ type: "SALE", saleId: sale.id })
        .where(and(eq(inventoryMovements.tenantId, shop.id), eq(inventoryMovements.productId, line.productId),
          eq(inventoryMovements.type, "ADJUSTMENT"), eq(inventoryMovements.reason, "Reserva temporal " + hold.id),
          eq(inventoryMovements.quantityDelta, -line.quantity), isNull(inventoryMovements.saleId)))
        .returning({ id: inventoryMovements.id });
      if (moved.length !== 1) throw new ProductQuoteError("Movimiento de reserva inconsistente", 409);
    }
    // No additional stock deduction: the hold is the only inventory allocation.
    await tx.update(bookingProductHolds).set({ state: "CHECKOUT", saleId: sale.id, checkoutStatus: "READY" }).where(eq(bookingProductHolds.id, hold.id));
    return { saleId: sale.id, created: true };
  });
}
