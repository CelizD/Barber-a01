import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments, barbers, barberServices, clients, giftCardRedemptions, giftCards,
  inventoryProducts, posSales, services, tenants, users,
} from "@/db/schema";
import { cancelBookingByToken, createPublicBooking, expirePendingDeposits, updateAppointmentStatus } from "@/modules/booking/service";
import { getBarberAvailabilityForDate } from "@/modules/booking/availability";
import { generateGiftCardCode, GiftCardError, validateGiftCardByTenantId } from "@/modules/giftcards/service";
import { createPosSale } from "@/modules/pos/service";

const cardIds: string[] = [];
const saleIds: string[] = [];
const appointmentIds: string[] = [];
const phone = "5588812345";

let tenant: typeof tenants.$inferSelect;
let owner: typeof users.$inferSelect;
let barber: typeof barbers.$inferSelect;
let service: typeof services.$inferSelect;
let product: typeof inventoryProducts.$inferSelect;
let dayOffset = 45;

async function packageCard() {
  const [card] = await db.insert(giftCards).values({
    tenantId: tenant.id, code: generateGiftCardCode("PKG"), type: "PREPAID_PACKAGE", title: "1 servicio",
    serviceId: service.id, totalCredits: 1, remainingCredits: 1, initialBalanceCents: 0, remainingBalanceCents: 0,
    recipientName: "Prueba vales", status: "ACTIVE",
  }).returning();
  cardIds.push(card.id);
  return card;
}

async function book(voucherCode: string) {
  let slot;
  while (!slot && dayOffset < 120) {
    const dateYmd = new Date(Date.now() + dayOffset++ * 86_400_000).toISOString().slice(0, 10);
    slot = (await getBarberAvailabilityForDate({ tenantId: tenant.id, barberId: barber.id, dateYmd, durationMinutes: 90 }))[0];
  }
  const { appointment } = await createPublicBooking({
    tenantSlug: tenant.slug, barberId: barber.id, serviceId: service.id, startsAtIso: slot!.startsAt,
    clientName: "Prueba vales", clientPhone: phone, voucherCode,
  });
  appointmentIds.push(appointment.id);
  return appointment;
}

async function reload(id: string) {
  const [card] = await db.select().from(giftCards).where(eq(giftCards.id, id));
  return card;
}

describe("prepaid voucher integrity", () => {
  beforeAll(async () => {
    [tenant] = await db.select().from(tenants).where(eq(tenants.slug, "vorantheus-club"));
    [owner] = await db.select().from(users).where(and(eq(users.tenantId, tenant.id), eq(users.role, "OWNER")));
    [barber] = await db.select().from(barbers).where(and(eq(barbers.tenantId, tenant.id), eq(barbers.isActive, true)));
    const [link] = await db.select().from(barberServices).where(eq(barberServices.barberId, barber.id));
    [service] = await db.select().from(services).where(eq(services.id, link.serviceId));
    [product] = await db.select().from(inventoryProducts).where(eq(inventoryProducts.tenantId, tenant.id));
  });

  afterAll(async () => {
    if (saleIds.length) await db.delete(posSales).where(inArray(posSales.id, saleIds));
    if (appointmentIds.length) await db.delete(appointments).where(inArray(appointments.id, appointmentIds));
    if (cardIds.length) await db.delete(giftCards).where(inArray(giftCards.id, cardIds));
    await db.delete(clients).where(and(eq(clients.tenantId, tenant.id), eq(clients.phone, phone)));
  });

  it("does not spend a service package on products only", async () => {
    const card = await packageCard();
    await expect(createPosSale({
      tenantId: tenant.id, cashierUserId: owner.id, items: [{ productId: product.id, quantity: 1 }],
      paymentMethod: "CARD", voucherCode: card.code,
    })).rejects.toThrow(GiftCardError);
    expect((await reload(card.id)).remainingCredits).toBe(1);
  });

  it("covers only the service and caps a manual sale at the package service price", async () => {
    const card = await packageCard();
    const serviceSubtotalCents = service.priceCents + 500_00;
    const quote = await validateGiftCardByTenantId({
      tenantId: tenant.id, code: card.code, serviceAmountCents: serviceSubtotalCents,
      targetAmountCents: serviceSubtotalCents + product.priceCents,
    });
    const sale = await createPosSale({
      tenantId: tenant.id, cashierUserId: owner.id, serviceSubtotalCents, tipCents: 2000,
      items: [{ productId: product.id, quantity: 1 }], paymentMethod: "CARD", voucherCode: card.code,
    });
    saleIds.push(sale.id);
    expect(quote.discountCents).toBe(service.priceCents);
    expect(sale.totalCents).toBe(500_00 + product.priceCents + 2000);
  });

  it("returns the credit when the client cancels before the appointment", async () => {
    const card = await packageCard();
    const appointment = await book(card.code);
    expect((await reload(card.id)).status).toBe("DEPLETED");
    await cancelBookingByToken(appointment.manageToken, tenant.slug);
    await cancelBookingByToken(appointment.manageToken, tenant.slug);
    expect(await reload(card.id)).toMatchObject({ remainingCredits: 1, status: "ACTIVE" });
    const [redemption] = await db.select().from(giftCardRedemptions).where(eq(giftCardRedemptions.giftCardId, card.id));
    expect(redemption.reversedAt).not.toBeNull();
  });

  it("returns the credit when staff cancel", async () => {
    const card = await packageCard();
    const appointment = await book(card.code);
    await updateAppointmentStatus({ tenantId: tenant.id, appointmentId: appointment.id, status: "CANCELLED", actorUserId: owner.id });
    expect(await reload(card.id)).toMatchObject({ remainingCredits: 1, status: "ACTIVE" });
  });

  it("returns the credit when an unpaid deposit expires", async () => {
    const card = await packageCard();
    const appointment = await book(card.code);
    await db.update(appointments)
      .set({ status: "PENDING", depositStatus: "PENDING", createdAt: new Date(Date.now() - 3_600_000) })
      .where(eq(appointments.id, appointment.id));
    await expirePendingDeposits(30);
    expect(await reload(card.id)).toMatchObject({ remainingCredits: 1, status: "ACTIVE" });
  });

  it("keeps the credit spent when a client cancels after the appointment time", async () => {
    const card = await packageCard();
    const appointment = await book(card.code);
    await db.update(appointments)
      .set({ startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000) })
      .where(eq(appointments.id, appointment.id));
    await cancelBookingByToken(appointment.manageToken, tenant.slug);
    expect((await reload(card.id)).remainingCredits).toBe(0);
  });
});
