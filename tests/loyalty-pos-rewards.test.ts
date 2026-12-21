import { randomUUID } from "node:crypto";
import { eq, and, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { db } from "@/db";
import {
  auditLogs,
  clients,
  clientEmailVerifications,
  clientHistoryClaims,
  loyaltyPointLots,
  loyaltyPosTokens,
  loyaltyRewards,
  loyaltyTransactions,
  tenants,
  users,
} from "@/db/schema";
import { configureProgram, enrollClient, listWallets } from "@/modules/loyalty/service";
import { awardLoyaltyPoints, redeemLoyaltyReward } from "@/modules/marketing/service";
import {
  availableBalance,
  expireBalance,
  issuePosReward,
  quotePosReward,
} from "@/modules/loyalty/pos";
import { listPosRedemptions } from "@/modules/loyalty/redemption-history";
import { createPosSale } from "@/modules/pos/service";
import { appendEntry } from "@/modules/payments/ledger";
import type { SessionPayload } from "@/lib/auth/jwt";
it("enforces tiers, one-time authenticated POS rewards, atomic discount, expiration and refund without double debit", async () => {
  const tag = randomUUID();
  const [a, b] = await db
    .insert(tenants)
    .values([
      { slug: "loyalty-pos-" + tag, name: "Shop A" },
      { slug: "loyalty-pos-other-" + tag, name: "Shop B" },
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
        fullName: "Client",
        passwordHash: "fixture",
      },
    ])
    .returning();
  const [c, d] = await db
    .insert(clients)
    .values([
      { tenantId: a.id, userId: user.id, email: user.email, phone: "100", fullName: "Client A" },
      { tenantId: b.id, phone: "200", fullName: "Client B" },
    ])
    .returning();
  const [reward] = await db
    .insert(loyaltyRewards)
    .values({
      tenantId: a.id,
      name: "Gold discount",
      pointsRequired: 10,
      discountPercent: 25,
      minTier: 2,
    })
    .returning();
  const session: SessionPayload = {
    sub: user.id,
    email: user.email,
    fullName: user.fullName,
    role: "CLIENT",
    tenantId: null,
    twoFactorVerified: true,
  };
  const config = {
    isActive: true,
    mode: "SPEND" as const,
    points: 1,
    spendStepCents: 10000,
    silverPoints: 10,
    goldPoints: 20,
    vipPoints: 100,
    expiryDays: 1,
  };
  const bonus = {
    tenantId: a.id,
    clientId: c.id,
    actorUserId: owner.id,
    reason: "Fixture",
    points: 20,
  };
  try {
    await configureProgram(a.id, owner.id, config);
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
    await enrollClient(session, a.id, c.id);
    await awardLoyaltyPoints({ ...bonus, points: 10 });
    await expect(issuePosReward(session, a.id, c.id, reward.id)).rejects.toThrow(
      "Puntos o nivel insuficientes",
    );
    await expect(redeemLoyaltyReward({ ...bonus, rewardId: reward.id })).rejects.toThrow("Nivel");
    await awardLoyaltyPoints({ ...bonus, points: 10 });
    expect((await listWallets(session))[0].tier).toBe(2);
    const code = await issuePosReward(session, a.id, c.id, reward.id);
    const quote = {
      tenantId: a.id,
      clientId: c.id,
      token: code.token,
      serviceSubtotalCents: 20000,
    };
    await expect(quotePosReward({ ...quote, tenantId: b.id, clientId: d.id })).rejects.toThrow();
    expect(await quotePosReward(quote)).toMatchObject({ discountCents: 5000, pointsRequired: 10 });
    const input = {
      tenantId: a.id,
      cashierUserId: owner.id,
      clientId: c.id,
      serviceSubtotalCents: 20000,
      paymentMethod: "CASH" as const,
      cashReceivedCents: 20000,
      expectedTotalCents: 15000,
      checkoutRequestId: randomUUID(),
      loyaltyToken: code.token,
    };
    await expect(createPosSale({ ...input, expectedTotalCents: 14000 })).rejects.toThrow(
      "total cambió",
    );
    await expect(createPosSale({ ...input, cashReceivedCents: 100 })).rejects.toThrow(
      "efectivo recibido",
    );
    expect(await availableBalance(db, a.id, c.id)).toBe(20);
    expect((await listPosRedemptions(a.id)).items).toHaveLength(0);
    const [sale, retry] = await Promise.all([createPosSale(input), createPosSale(input)]);
    expect(sale.id).toBe(retry.id);
    const history = await listPosRedemptions(a.id);
    expect(history.items).toHaveLength(1);
    expect(history.items[0]).toMatchObject({
      saleId: sale.id,
      kind: "REWARD",
      pointsSpent: 10,
      discountCents: 5000,
      benefitName: "Gold discount",
    });
    expect((await listPosRedemptions(b.id)).items).toHaveLength(0);
    expect(sale).toMatchObject({
      loyaltyDiscountCents: 5000,
      totalCents: 15000,
      cashChangeCents: 5000,
    });
    expect(await availableBalance(db, a.id, c.id)).toBe(11);
    await expect(createPosSale({ ...input, checkoutRequestId: randomUUID() })).rejects.toThrow(
      "Código no disponible",
    );
    expect(
      await db.select().from(loyaltyPosTokens).where(eq(loyaltyPosTokens.usedSaleId, sale.id)),
    ).toHaveLength(1);
    // Expire the remaining positive lots, including the one point earned by this purchase.
    await db
      .update(loyaltyPointLots)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(and(eq(loyaltyPointLots.tenantId, a.id), eq(loyaltyPointLots.clientId, c.id)));
    expect(await availableBalance(db, a.id, c.id)).toBe(0);
    await db.transaction((tx) => expireBalance(tx, a.id, c.id));
    await db.transaction((tx) => expireBalance(tx, a.id, c.id));
    const expired = await db
      .select()
      .from(loyaltyTransactions)
      .where(and(eq(loyaltyTransactions.tenantId, a.id), eq(loyaltyTransactions.type, "EXPIRE")));
    expect(expired.reduce((s, t) => s + t.pointsDelta, 0)).toBe(-11);
    // Synthetic confirmed refund event; the award is already expired so do not deduct it again.
    await db.transaction((tx) =>
      appendEntry(tx, {
        tenantId: a.id,
        referenceType: "pos_sale",
        referenceId: sale.id,
        kind: "REFUND",
        method: "stripe",
        amountCents: -100,
        currency: "MXN",
        resourceId: randomUUID(),
      }),
    );
    expect(await availableBalance(db, a.id, c.id)).toBe(0);
    expect((await listPosRedemptions(a.id)).items[0].refundedCents).toBe(100);
    // Fresh code loses eligibility if profile is no longer verified or it expires.
    await awardLoyaltyPoints(bonus);
    const fresh = await issuePosReward(session, a.id, c.id, reward.id);
    await db
      .update(loyaltyPosTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(loyaltyPosTokens.tenantId, a.id));
    await expect(quotePosReward({ ...quote, token: fresh.token })).rejects.toThrow("vencido");
    const fresh2 = await issuePosReward(session, a.id, c.id, reward.id);
    await db
      .update(users)
      .set({ email: "changed-" + user.email })
      .where(eq(users.id, user.id));
    await expect(quotePosReward({ ...quote, token: fresh2.token })).rejects.toThrow(
      "Recompensa no disponible",
    );
    const roleResult = await db.execute(
      sql`SELECT relrowsecurity FROM pg_class WHERE relname IN ('loyalty_point_lots','loyalty_pos_tokens')`,
    );
    expect(roleResult.rows).toHaveLength(2);
    expect(roleResult.rows.every((r) => r.relrowsecurity)).toBe(true);
  } finally {
    await db.delete(auditLogs).where(eq(auditLogs.tenantId, a.id));
    await db.delete(tenants).where(eq(tenants.id, a.id));
    await db.delete(tenants).where(eq(tenants.id, b.id));
    await db.delete(users).where(eq(users.id, user.id));
  }
});
