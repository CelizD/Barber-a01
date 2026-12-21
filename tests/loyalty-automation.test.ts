import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { it, expect } from "vitest";
import { db } from "@/db";
import {
  tenants,
  clients,
  users,
  loyaltyEnrollments,
  auditLogs,
  loyaltyTransactions,
} from "@/db/schema";
import { configureProgram } from "@/modules/loyalty/service";
import {
  automationInput,
  preferencesInput,
  saveAutomation,
  automationOverview,
  runLoyaltyAutomation,
  savePreferences,
} from "@/modules/loyalty/automation";
import { createPosSale } from "@/modules/pos/service";
import { appendEntry } from "@/modules/payments/ledger";
it("validates bounded promotion dates and birthdays without a birth year", () => {
  expect(
    automationInput.safeParse({
      promoMultiplier: 2,
      promoStart: "2026-01-02",
      promoEnd: "2026-01-01",
      birthdayPoints: 20,
      recoveryDays: 30,
      expiryNoticeDays: 7,
    }).success,
  ).toBe(false);
  const p = {
    tenantId: randomUUID(),
    clientId: randomUUID(),
    campaignOptIn: true,
    birthMonth: 2,
    birthDay: 29,
  };
  expect(preferencesInput.safeParse(p).success).toBe(true);
  expect(preferencesInput.safeParse({ ...p, birthDay: 30 }).success).toBe(false);
});
it("applies scoped promotions, cumulative refunds, opted-in annual birthdays and deduplicated notices", async () => {
  const tag = randomUUID(),
    today = new Date(),
    day = today.toISOString().slice(0, 10);
  const [a, b] = await db
    .insert(tenants)
    .values([
      { slug: "auto-a-" + tag, name: "A", timezone: "UTC" },
      { slug: "auto-b-" + tag, name: "B", timezone: "UTC" },
    ])
    .returning();
  const [owner] = await db
    .insert(users)
    .values({
      tenantId: a.id,
      role: "OWNER",
      email: tag + "@example.invalid",
      passwordHash: "fixture",
      fullName: "Owner",
    })
    .returning();
  const [c, d, e] = await db
    .insert(clients)
    .values([
      { tenantId: a.id, fullName: "One", phone: "1" },
      { tenantId: a.id, fullName: "Two", phone: "2" },
      { tenantId: b.id, fullName: "Other", phone: "1" },
    ])
    .returning();
  const old = new Date(Date.now() - 40 * 86400000);
  try {
    await configureProgram(a.id, owner.id, {
      isActive: true,
      mode: "SPEND",
      points: 10,
      spendStepCents: 10000,
      expiryDays: 3,
    });
    await saveAutomation(a.id, owner.id, {
      promoMultiplier: 2,
      promoStart: day,
      promoEnd: day,
      birthdayPoints: 15,
      recoveryDays: 30,
      expiryNoticeDays: 7,
    });
    await db.insert(loyaltyEnrollments).values([
      {
        tenantId: a.id,
        clientId: c.id,
        enrolledAt: old,
        campaignOptIn: true,
        birthMonth: today.getUTCMonth() + 1,
        birthDay: today.getUTCDate(),
      },
      { tenantId: a.id, clientId: d.id, enrolledAt: old },
      { tenantId: b.id, clientId: e.id, enrolledAt: old },
    ]);
    const session = {
      sub: owner.id,
      email: owner.email,
      fullName: owner.fullName,
      role: "CLIENT" as const,
      tenantId: null,
      twoFactorVerified: true,
    };
    await expect(
      savePreferences(session, {
        tenantId: b.id,
        clientId: e.id,
        campaignOptIn: true,
        birthMonth: null,
        birthDay: null,
      }),
    ).rejects.toThrow();
    const sale = await createPosSale({
      tenantId: a.id,
      clientId: c.id,
      cashierUserId: owner.id,
      serviceSubtotalCents: 10000,
      tipCents: 0,
      paymentMethod: "CASH",
      cashReceivedCents: 10000,
      expectedTotalCents: 10000,
      checkoutRequestId: randomUUID(),
    });
    const balance = async () =>
      Number(
        (
          await db.execute(
            sql`SELECT public.loyalty_available_balance(${a.id}::uuid,${c.id}::uuid) AS n`,
          )
        ).rows[0].n,
      );
    expect(await balance()).toBe(20);
    const refund = {
      tenantId: a.id,
      referenceType: "pos_sale" as const,
      referenceId: sale.id,
      kind: "REFUND" as const,
      method: "stripe" as const,
      currency: "MXN",
      amountCents: -2500,
      resourceId: randomUUID(),
    };
    await db.transaction((tx) => appendEntry(tx, refund));
    expect(await balance()).toBe(15);
    await db.transaction((tx) => appendEntry(tx, refund));
    expect(await balance()).toBe(15);
    await db.transaction((tx) =>
      appendEntry(tx, { ...refund, resourceId: randomUUID(), amountCents: -7500 }),
    );
    expect(await balance()).toBe(0);
    // An inactive opted-in client gets an in-app recovery message; once per inactivity episode.
    await db.execute(
      sql`UPDATE public.loyalty_enrollments SET campaign_opt_in=true WHERE tenant_id=${a.id}::uuid AND client_id=${d.id}::uuid`,
    );
    await runLoyaltyAutomation();
    await runLoyaltyAutomation();
    expect(await balance()).toBe(15);
    const rows = (
      await db.execute(
        sql`SELECT kind,count(*)::int AS n FROM public.loyalty_automation_events WHERE tenant_id=${a.id}::uuid GROUP BY kind`,
      )
    ).rows;
    expect(rows).toEqual(
      expect.arrayContaining([
        { kind: "BIRTHDAY", n: 1 },
        { kind: "RECOVERY", n: 1 },
        { kind: "EXPIRY", n: 1 },
      ]),
    );
    expect((await automationOverview(b.id)).statistics.enrolled).toBe(1);
    expect((await automationOverview(b.id)).statistics.earned).toBe("0");
    expect((await automationOverview(a.id)).statistics.reversed).toBe("20");
    const credits = await db
      .select()
      .from(loyaltyTransactions)
      .where(eq(loyaltyTransactions.tenantId, a.id));
    expect(credits.filter((x) => x.type === "REVERSAL")).toHaveLength(2);
  } finally {
    await db.delete(auditLogs).where(eq(auditLogs.tenantId, a.id));
    await db.delete(tenants).where(eq(tenants.id, a.id));
    await db.delete(tenants).where(eq(tenants.id, b.id));
  }
});
