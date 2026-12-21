import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { db } from "@/db";
import {
  auditLogs,
  clients,
  clientEmailVerifications,
  clientHistoryClaims,
  financialEntries,
  loyaltyRewards,
  loyaltyTransactions,
  tenants,
  users,
} from "@/db/schema";
import { configureProgram, enrollClient, listWallets } from "@/modules/loyalty/service";
import { awardLoyaltyPoints, redeemLoyaltyReward } from "@/modules/marketing/service";
import { createPosSale } from "@/modules/pos/service";
import { appendEntry } from "@/modules/payments/ledger";
import type { SessionPayload } from "@/lib/auth/jwt";

it("enrolls verified clients, isolates tenants, awards once, reverses confirmed refunds and prevents concurrent overspending", async () => {
  const tag = randomUUID();
  const [a, b] = await db
    .insert(tenants)
    .values([
      { slug: "loyalty-a-" + tag, name: "A" },
      { slug: "loyalty-b-" + tag, name: "B" },
    ])
    .returning();
  const [owner, user] = await db
    .insert(users)
    .values([
      {
        tenantId: a.id,
        role: "OWNER",
        email: "owner-" + tag + "@example.invalid",
        fullName: "Owner",
        passwordHash: "fixture",
      },
      {
        role: "CLIENT",
        email: tag + "@example.invalid",
        fullName: "Customer",
        passwordHash: "fixture",
      },
    ])
    .returning();
  const session: SessionPayload = {
    sub: user.id,
    email: user.email,
    fullName: user.fullName,
    role: "CLIENT",
    tenantId: null,
    twoFactorVerified: true,
  };
  const [c, d] = await db
    .insert(clients)
    .values([
      { tenantId: a.id, userId: user.id, email: user.email, phone: "100", fullName: "A client" },
      { tenantId: b.id, userId: user.id, email: user.email, phone: "100", fullName: "B client" },
    ])
    .returning();
  const [reward, foreignReward] = await db
    .insert(loyaltyRewards)
    .values([
      { tenantId: a.id, name: "Reward", pointsRequired: 10 },
      { tenantId: b.id, name: "Other", pointsRequired: 1 },
    ])
    .returning();
  const base = { tenantId: a.id, clientId: c.id, actorUserId: owner.id };
  const balance = async () =>
    Number(
      (
        await db
          .select({ total: sql<string>`coalesce(sum(${loyaltyTransactions.pointsDelta}),0)` })
          .from(loyaltyTransactions)
          .where(
            and(eq(loyaltyTransactions.tenantId, a.id), eq(loyaltyTransactions.clientId, c.id)),
          )
      )[0].total,
    );
  try {
    await configureProgram(a.id, owner.id, {
      isActive: true,
      mode: "SPEND",
      points: 5,
      spendStepCents: 10000,
    });
    await expect(enrollClient(session, a.id, c.id)).rejects.toThrow("Perfil no disponible");
    await db.insert(clientEmailVerifications).values({
      userId: user.id,
      email: user.email,
      nonce: randomUUID(),
      sentAt: new Date(),
      expiresAt: new Date(Date.now() + 60000),
      verifiedAt: new Date(),
    });
    await db.insert(clientHistoryClaims).values({
      userId: user.id,
      tenantId: a.id,
      clientId: c.id,
      email: user.email,
      status: "APPROVED",
    });
    await expect(enrollClient(session, b.id, d.id)).rejects.toThrow("Perfil no disponible");
    await expect(
      awardLoyaltyPoints({ ...base, clientId: d.id, points: 10, reason: "test" }),
    ).rejects.toThrow("Cliente no encontrado");
    await expect(redeemLoyaltyReward({ ...base, rewardId: foreignReward.id })).rejects.toThrow(
      "Recompensa no encontrada",
    );
    const saleInput = {
      tenantId: a.id,
      cashierUserId: owner.id,
      clientId: c.id,
      serviceSubtotalCents: 20000,
      tipCents: 1000,
      paymentMethod: "CASH" as const,
      cashReceivedCents: 25000,
      expectedTotalCents: 21000,
    };
    await createPosSale({ ...saleInput, checkoutRequestId: randomUUID() });
    expect(await balance()).toBe(0);
    await enrollClient(session, a.id, c.id);
    await enrollClient(session, a.id, c.id);
    const request = { ...saleInput, checkoutRequestId: randomUUID() };
    const sale = await createPosSale(request);
    await createPosSale(request);
    expect(await balance()).toBe(10);
    const wallets = await listWallets(session);
    expect(wallets).toHaveLength(1);
    expect(wallets[0]).toMatchObject({ tenantId: a.id, enrolled: true, balance: 10 });
    const results = await Promise.allSettled([
      redeemLoyaltyReward({ ...base, rewardId: reward.id, requestId: randomUUID() }),
      redeemLoyaltyReward({ ...base, rewardId: reward.id, requestId: randomUUID() }),
    ]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await balance()).toBe(0);
    const refund = {
      tenantId: a.id,
      referenceType: "pos_sale" as const,
      referenceId: sale.id,
      kind: "REFUND" as const,
      method: "stripe" as const,
      amountCents: -10500,
      currency: "MXN",
      resourceId: randomUUID(),
    };
    // Synthetic ledger events exercise the same trigger as a confirmed provider refund.
    await db.transaction((tx) => appendEntry(tx, refund));
    expect(await balance()).toBe(-5);
    await db.transaction((tx) => appendEntry(tx, refund));
    expect(await balance()).toBe(-5);
    await db.transaction((tx) => appendEntry(tx, { ...refund, resourceId: randomUUID() }));
    expect(await balance()).toBe(-10);
    const bonus = { ...base, points: 20, reason: "fixture", requestId: randomUUID() };
    await awardLoyaltyPoints(bonus);
    await awardLoyaltyPoints(bonus);
    expect(await balance()).toBe(10);
    const debit = { ...base, rewardId: reward.id, requestId: randomUUID() };
    const first = await redeemLoyaltyReward(debit);
    const second = await redeemLoyaltyReward(debit);
    expect(first.transaction.id).toBe(second.transaction.id);
    expect(await balance()).toBe(0);
    const security = await db.execute(
      sql`SELECT relname,relrowsecurity FROM pg_class WHERE relname IN ('loyalty_programs','loyalty_enrollments','loyalty_transactions','loyalty_rewards')`,
    );
    expect(security.rows).toHaveLength(4);
    expect(security.rows.every((r) => r.relrowsecurity)).toBe(true);
    expect(
      await db.select().from(financialEntries).where(eq(financialEntries.referenceId, sale.id)),
    ).toHaveLength(3);
  } finally {
    await db.delete(auditLogs).where(eq(auditLogs.tenantId, a.id));
    await db.delete(tenants).where(eq(tenants.id, a.id));
    await db.delete(tenants).where(eq(tenants.id, b.id));
    await db.delete(users).where(eq(users.id, user.id));
  }
});
