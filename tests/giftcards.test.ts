import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  barbers,
  giftCards,
  posSales,
  prepaidPackagePlans,
  services,
  tenants,
  users,
} from "@/db/schema";
import {
  createPackagePlan,
  generateGiftCardCode,
  GiftCardError,
  issueGiftCard,
  listGiftCardOverview,
  normalizeGiftCardCode,
  updateGiftCardStatus,
  validateGiftCardByTenantId,
  validateGiftCardByTenantSlug,
} from "@/modules/giftcards/service";
import { createPosSale } from "@/modules/pos/service";
import { createPublicBooking } from "@/modules/booking/service";

const createdCardIds: string[] = [];
const createdPlanIds: string[] = [];
const createdSaleIds: string[] = [];
const createdAppointmentIds: string[] = [];

describe("Module 16: Gift Cards & Prepaid Packages", () => {
  afterAll(async () => {
    if (createdSaleIds.length > 0) {
      await db.delete(posSales).where(inArray(posSales.id, createdSaleIds));
    }
    if (createdAppointmentIds.length > 0) {
      await db.delete(appointments).where(inArray(appointments.id, createdAppointmentIds));
    }
    if (createdCardIds.length > 0) {
      await db.delete(giftCards).where(inArray(giftCards.id, createdCardIds));
    }
    if (createdPlanIds.length > 0) {
      await db.delete(prepaidPackagePlans).where(inArray(prepaidPackagePlans.id, createdPlanIds));
    }
  });

  it("generates and normalizes redeemable voucher codes", () => {
    const code = generateGiftCardCode("GFT");
    expect(code).toMatch(/^GFT-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(normalizeGiftCardCode("  gft-ab12-cd34  ")).toBe("GFT-AB12-CD34");
  });

  it("issues a monetary Gift Card, validates it, and redeems it in POS while preserving barber commission", async () => {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    const [owner] = await db
      .select()
      .from(users)
      .where(eq(users.tenantId, tenant.id))
      .limit(1);
    const [barber] = await db
      .select()
      .from(barbers)
      .where(eq(barbers.tenantId, tenant.id))
      .limit(1);

    const card = await issueGiftCard({
      tenantId: tenant.id,
      actorUserId: owner.id,
      type: "GIFT_CARD",
      title: "Gift Card Test $500",
      amountCents: 50000,
      recipientName: "Cliente Gift Test",
      purchaserName: "Comprador Test",
    });
    createdCardIds.push(card.id);
    expect(card.code.startsWith("GFT-")).toBe(true);
    expect(card.remainingBalanceCents).toBe(50000);

    const validation = await validateGiftCardByTenantId({
      tenantId: tenant.id,
      code: card.code.toLowerCase(),
      targetAmountCents: 30000,
    });
    expect(validation.discountCents).toBe(30000);

    const sale = await createPosSale({
      tenantId: tenant.id,
      cashierUserId: owner.id,
      barberId: barber.id,
      serviceSubtotalCents: 30000,
      tipCents: 5000,
      paymentMethod: "CARD",
      voucherCode: card.code,
      notes: "Prueba canje Gift Card",
    });
    createdSaleIds.push(sale.id);

    // 30000 service covered by gift card -> only 5000 tip left to charge
    expect(sale.totalCents).toBe(5000);
    // Commission is still calculated on full service subtotal
    expect(sale.commissionCents).toBeGreaterThan(0);
    expect(sale.notes).toContain(card.code);

    const [reloaded] = await db.select().from(giftCards).where(eq(giftCards.id, card.id));
    expect(reloaded.remainingBalanceCents).toBe(20000);
    expect(reloaded.status).toBe("ACTIVE");
  });

  it("creates a Prepaid Package plan, issues a 5-use package, and redeems 1 credit during online booking", async () => {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    const [owner] = await db
      .select()
      .from(users)
      .where(eq(users.tenantId, tenant.id))
      .limit(1);
    const [barber] = await db
      .select()
      .from(barbers)
      .where(eq(barbers.tenantId, tenant.id))
      .limit(1);
    const [service] = await db
      .select()
      .from(services)
      .where(eq(services.tenantId, tenant.id))
      .limit(1);

    const plan = await createPackagePlan({
      tenantId: tenant.id,
      actorUserId: owner.id,
      name: "Paquete 5 Cortes Test",
      serviceId: service.id,
      totalCredits: 5,
      priceCents: Math.round(service.priceCents * 5 * 0.85),
      validityDays: 180,
    });
    createdPlanIds.push(plan.id);

    const pkg = await issueGiftCard({
      tenantId: tenant.id,
      actorUserId: owner.id,
      type: "PREPAID_PACKAGE",
      packagePlanId: plan.id,
      recipientName: "Cliente Paquete Test",
    });
    createdCardIds.push(pkg.id);
    expect(pkg.code.startsWith("PKG-")).toBe(true);
    expect(pkg.remainingCredits).toBe(5);

    const publicValidation = await validateGiftCardByTenantSlug({
      tenantSlug: tenant.slug,
      code: pkg.code,
      targetAmountCents: service.priceCents,
      serviceId: service.id,
    });
    expect(publicValidation.discountCents).toBe(service.priceCents);
    expect(publicValidation.creditsToUse).toBe(1);

    // Book a weekday slot far in the future to avoid conflicts
    const futureDate = new Date(Date.now() + 28 * 24 * 60 * 60 * 1000);
    if (futureDate.getUTCDay() === 0) futureDate.setUTCDate(futureDate.getUTCDate() + 1);
    futureDate.setUTCHours(17, 0, 0, 0);

    const booking = await createPublicBooking({
      tenantSlug: tenant.slug,
      barberId: barber.id,
      serviceId: service.id,
      startsAtIso: futureDate.toISOString(),
      clientName: "Cliente Paquete Test",
      clientPhone: "+525599887766",
      voucherCode: pkg.code,
    });
    createdAppointmentIds.push(booking.appointment.id);

    expect(booking.appointment.priceCents).toBe(0);
    expect(booking.appointment.depositCents).toBe(0);
    expect(booking.appointment.status).toBe("CONFIRMED");
    expect(booking.appointment.notes).toContain(pkg.code);

    const [reloadedPkg] = await db.select().from(giftCards).where(eq(giftCards.id, pkg.id));
    expect(reloadedPkg.remainingCredits).toBe(4);
    expect(reloadedPkg.status).toBe("ACTIVE");

    // Cancelling the card blocks further validation
    await updateGiftCardStatus({
      tenantId: tenant.id,
      cardId: pkg.id,
      status: "CANCELLED",
      actorUserId: owner.id,
    });

    await expect(
      validateGiftCardByTenantId({
        tenantId: tenant.id,
        code: pkg.code,
        targetAmountCents: service.priceCents,
      }),
    ).rejects.toThrow(GiftCardError);

    const overview = await listGiftCardOverview(tenant.id);
    expect(overview.recentRedemptions.some((r) => r.code === pkg.code)).toBe(true);
  });
});
