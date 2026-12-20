import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  clients,
  loyaltyRewards,
  loyaltyTransactions,
  marketingCampaigns,
  tenants,
  users,
} from "@/db/schema";
import {
  awardLoyaltyPoints,
  findApplicableOffPeakPromo,
  launchMarketingCampaign,
  MarketingError,
  redeemLoyaltyReward,
} from "@/modules/marketing/service";
import { computeRatePercent, getBusinessReports } from "@/modules/analytics/service";

describe("Phase 3: Marketing, Loyalty, Off-Peak Promos & Executive Reports", () => {
  const createdTxIds: string[] = [];
  const createdCampaignIds: string[] = [];

  afterAll(async () => {
    for (const id of createdTxIds) {
      await db.delete(loyaltyTransactions).where(eq(loyaltyTransactions.id, id));
    }
    for (const id of createdCampaignIds) {
      await db.delete(marketingCampaigns).where(eq(marketingCampaigns.id, id));
    }
  });

  it("matches off-peak promotion windows accurately", () => {
    const promos = [
      {
        id: "p1",
        name: "Mañanas Valle",
        code: "VALLE15",
        discountPercent: 15,
        daysOfWeekJson: [1, 2, 3],
        startTime: "09:00",
        endTime: "13:00",
        isActive: true,
      },
    ];

    // Tuesday 10:30 UTC -> matches
    expect(findApplicableOffPeakPromo(promos, new Date("2027-07-06T10:30:00.000Z"))?.code).toBe(
      "VALLE15",
    );
    // Tuesday 16:00 UTC -> outside window
    expect(findApplicableOffPeakPromo(promos, new Date("2027-07-06T16:00:00.000Z"))).toBeNull();
    // Sunday 10:30 UTC -> not an active day
    expect(findApplicableOffPeakPromo(promos, new Date("2027-07-04T10:30:00.000Z"))).toBeNull();
  });

  it("computes rate percentages safely", () => {
    expect(computeRatePercent(0, 0)).toBe(0);
    expect(computeRatePercent(1, 4)).toBe(25);
    expect(computeRatePercent(2, 3)).toBe(66.7);
  });

  it("awards and redeems loyalty points, sends campaigns, and builds business reports", async () => {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    const [owner] = await db
      .select()
      .from(users)
      .where(and(eq(users.tenantId, tenant.id), eq(users.role, "OWNER")))
      .limit(1);
    const [client] = await db
      .select()
      .from(clients)
      .where(eq(clients.tenantId, tenant.id))
      .limit(1);
    const [reward] = await db
      .select()
      .from(loyaltyRewards)
      .where(eq(loyaltyRewards.tenantId, tenant.id))
      .limit(1);

    // Award enough points to redeem the reward
    const awardTx = await awardLoyaltyPoints({
      tenantId: tenant.id,
      clientId: client.id,
      points: reward.pointsRequired,
      reason: "Prueba integración puntos",
      actorUserId: owner.id,
    });
    createdTxIds.push(awardTx.id);

    const redeemed = await redeemLoyaltyReward({
      tenantId: tenant.id,
      clientId: client.id,
      rewardId: reward.id,
      actorUserId: owner.id,
    });
    createdTxIds.push(redeemed.transaction.id);
    expect(redeemed.transaction.pointsDelta).toBe(-reward.pointsRequired);

    // Attempting to award 0 points fails with MarketingError
    await expect(
      awardLoyaltyPoints({
        tenantId: tenant.id,
        clientId: client.id,
        points: 0,
        reason: "Invalid",
        actorUserId: owner.id,
      }),
    ).rejects.toBeInstanceOf(MarketingError);

    // Campaign dispatch
    const campaign = await launchMarketingCampaign({
      tenantId: tenant.id,
      actorUserId: owner.id,
      name: "Campaña Test Fase 3",
      type: "LOYALTY_BLAST",
      channel: "WHATSAPP",
      messageBody: "Mensaje de prueba para clientes.",
    });
    createdCampaignIds.push(campaign.id);
    expect(campaign.recipientsCount).toBeGreaterThan(0);

    // Business report
    const report = await getBusinessReports({ tenantId: tenant.id, period: "month" });
    expect(report.period).toBe("month");
    expect(report.clientsMix.newClientsCount + report.clientsMix.returningClientsCount).toBeGreaterThan(
      0,
    );
    expect(report.barberPerformance.length).toBeGreaterThan(0);
  });
});
