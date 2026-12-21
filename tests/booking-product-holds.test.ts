import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { db } from "@/db";
import { appointments, barbers, bookingProductHolds, clients, inventoryMovements, inventoryProducts, posSaleItems, posSales, services, tenants } from "@/db/schema";
import { parseProductHold, releaseExpiredBookingProductHolds, reserveBookingProducts, stageBookingProductCheckout } from "@/modules/booking/product-holds";

it("normalizes items for idempotency, including unordered duplicate entries", () => {
  const id = randomUUID();
  const base = { requestId: randomUUID(), expectedTotalCents: 3000, currency: "MXN" };
  const a = parseProductHold({ ...base, items: [{ productId: id, quantity: 3 }] });
  const b = parseProductHold({ ...base, items: [{ productId: id, quantity: 2 }, { productId: id, quantity: 1 }] });
  expect(a.requestHash).toBe(b.requestHash);
  expect(() => parseProductHold({ ...base, expectedTotalCents: 0, items: a.items })).toThrow();
});

it("reserves once, rejects overselling and restores stock once on expiry", async () => {
  const [shop] = await db.insert(tenants).values({ name: "Holds test", slug: "holds-" + randomUUID(), currency: "MXN" }).returning();
  try {
    const [barber] = await db.insert(barbers).values({ tenantId: shop.id, displayName: "Test" }).returning();
    const [service] = await db.insert(services).values({ tenantId: shop.id, name: "Test", priceCents: 1000 }).returning();
    const [client] = await db.insert(clients).values({ tenantId: shop.id, fullName: "Test", phone: "1234567890" }).returning();
    const [product] = await db.insert(inventoryProducts).values({ tenantId: shop.id, name: "Cera", priceCents: 1500, stockQuantity: 2 }).returning();
    const [first, second] = await db.insert(appointments).values([0, 1].map(n => ({
      tenantId: shop.id, barberId: barber.id, serviceId: service.id, clientId: client.id, priceCents: 1000,
      startsAt: new Date(Date.now() + (24 + n * 2) * 3600000), endsAt: new Date(Date.now() + (25 + n * 2) * 3600000),
      manageToken: randomUUID(), reviewToken: randomUUID(),
    }))).returning();
    const request = { requestId: randomUUID(), expectedTotalCents: 3000, currency: "MXN", items: [{ productId: product.id, quantity: 2 }] };
    const stock = async () => (await db.select().from(inventoryProducts).where(eq(inventoryProducts.id, product.id)))[0].stockQuantity;
    await expect(reserveBookingProducts(shop.slug, first.manageToken, { ...request, expectedTotalCents: 1 })).rejects.toMatchObject({ status: 409 });
    expect(await stock()).toBe(2);
    const [a, b] = await Promise.allSettled([
      reserveBookingProducts(shop.slug, first.manageToken, request),
      reserveBookingProducts(shop.slug, second.manageToken, { ...request, requestId: randomUUID() }),
    ]);
    expect([a, b].filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(await stock()).toBe(0);
    const winner = a.status === "fulfilled" ? a.value : b.status === "fulfilled" ? b.value : null;
    if (!winner) throw new Error("Expected a hold");
    const token = winner.appointmentId === first.id ? first.manageToken : second.manageToken;
    const replay = await reserveBookingProducts(shop.slug, token, { ...request, requestId: winner.requestId });
    expect(replay.id).toBe(winner.id);
    await expect(reserveBookingProducts(shop.slug, token, { ...request, requestId: winner.requestId, expectedTotalCents: 1 })).rejects.toMatchObject({ status: 409 });
    await db.update(bookingProductHolds).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(bookingProductHolds.id, winner.id));
    await Promise.all([releaseExpiredBookingProductHolds(), releaseExpiredBookingProductHolds()]);
    expect(await stock()).toBe(2);
    const movements = await db.select().from(inventoryMovements).where(eq(inventoryMovements.productId, product.id));
    expect(movements.map(m => m.quantityDelta).sort()).toEqual([-2, 2]);
    const [after] = await db.select().from(appointments).where(eq(appointments.id, winner.appointmentId));
    expect(after.status).toBe("CONFIRMED");
    // A pending checkout captures the hold once and must never be expired as unpaid stock.
    const next = await reserveBookingProducts(shop.slug, token, { ...request, requestId: randomUUID() });
    const wrongToken = winner.appointmentId === first.id ? second.manageToken : first.manageToken;
    await expect(stageBookingProductCheckout(shop.slug, wrongToken, next.id)).rejects.toMatchObject({ status: 404 });
    const claims = await Promise.all([
      stageBookingProductCheckout(shop.slug, token, next.id),
      stageBookingProductCheckout(shop.slug, token, next.id),
    ]);
    expect(claims.filter(c => c.created)).toHaveLength(1);
    expect(claims[0].saleId).toBe(claims[1].saleId);
    expect(await stock()).toBe(0);
    const [sale] = await db.select().from(posSales).where(eq(posSales.id, claims[0].saleId));
    expect(sale).toMatchObject({ appointmentId: null, paymentStatus: "PENDING_LINK", productsSubtotalCents: 3000, totalCents: 3000, paymentLinkUrl: null });
    const items = await db.select().from(posSaleItems).where(eq(posSaleItems.saleId, sale.id));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ productId: product.id, quantity: 2, unitPriceCents: 1500 });
    await db.update(bookingProductHolds).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(bookingProductHolds.id, next.id));
    await releaseExpiredBookingProductHolds();
    expect(await stock()).toBe(0);
    await expect(reserveBookingProducts(shop.slug, token, { ...request, requestId: randomUUID() })).rejects.toMatchObject({ status: 409 });
    const [stillBooked] = await db.select().from(appointments).where(eq(appointments.id, winner.appointmentId));
    expect(stillBooked.status).toBe("CONFIRMED");
  } finally {
    await db.delete(bookingProductHolds).where(eq(bookingProductHolds.tenantId, shop.id));
    await db.delete(posSales).where(eq(posSales.tenantId, shop.id));
    await db.delete(appointments).where(eq(appointments.tenantId, shop.id));
    await db.delete(tenants).where(eq(tenants.id, shop.id));
  }
});
