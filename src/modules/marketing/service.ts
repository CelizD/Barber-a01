import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  clients,
  loyaltyRewards,
  loyaltyTransactions,
  marketingCampaigns,
  offPeakPromotions,
  type CampaignChannel,
  type CampaignType,
} from "@/db/schema";
import { dispatchNotification } from "@/lib/integrations/notifications";
import { recordAuditLog } from "@/lib/audit";

export class MarketingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarketingError";
  }
}

export interface ClientLoyaltyBalance {
  clientId: string;
  fullName: string;
  phone: string;
  email: string | null;
  visitsCount: number;
  pointsBalance: number;
  lastVisitAt: string | null;
}

export interface OffPeakPromoShape {
  id: string;
  name: string;
  code: string;
  discountPercent: number;
  daysOfWeekJson: number[];
  startTime: string;
  endTime: string;
  isActive: boolean;
}

/**
 * Pure helper to determine whether a UTC timestamp matches an active off-peak promotion window.
 */
export function findApplicableOffPeakPromo(
  promos: OffPeakPromoShape[],
  dateUtc: Date,
): OffPeakPromoShape | null {
  const day = dateUtc.getUTCDay();
  const hh = String(dateUtc.getUTCHours()).padStart(2, "0");
  const mm = String(dateUtc.getUTCMinutes()).padStart(2, "0");
  const hhmm = `${hh}:${mm}`;

  const matching = promos
    .filter(
      (p) =>
        p.isActive &&
        Array.isArray(p.daysOfWeekJson) &&
        p.daysOfWeekJson.includes(day) &&
        hhmm >= p.startTime &&
        hhmm < p.endTime,
    )
    .sort((a, b) => b.discountPercent - a.discountPercent);

  return matching[0] ?? null;
}

export async function getMarketingOverview(tenantId: string) {
  const [rewards, txs, tenantClients, promos, campaigns] = await Promise.all([
    db
      .select()
      .from(loyaltyRewards)
      .where(and(eq(loyaltyRewards.tenantId, tenantId), eq(loyaltyRewards.isActive, true))),
    db
      .select()
      .from(loyaltyTransactions)
      .where(eq(loyaltyTransactions.tenantId, tenantId)),
    db.select().from(clients).where(eq(clients.tenantId, tenantId)),
    db
      .select()
      .from(offPeakPromotions)
      .where(eq(offPeakPromotions.tenantId, tenantId))
      .orderBy(desc(offPeakPromotions.createdAt)),
    db
      .select()
      .from(marketingCampaigns)
      .where(eq(marketingCampaigns.tenantId, tenantId))
      .orderBy(desc(marketingCampaigns.sentAt))
      .limit(30),
  ]);

  const pointsByClient = new Map<string, number>();
  for (const tx of txs) {
    pointsByClient.set(tx.clientId, (pointsByClient.get(tx.clientId) ?? 0) + tx.pointsDelta);
  }

  const balances: ClientLoyaltyBalance[] = tenantClients
    .map((c) => ({
      clientId: c.id,
      fullName: c.fullName,
      phone: c.phone,
      email: c.email,
      visitsCount: c.visitsCount,
      pointsBalance: Math.max(0, pointsByClient.get(c.id) ?? 0),
      lastVisitAt: c.lastVisitAt ? c.lastVisitAt.toISOString() : null,
    }))
    .sort((a, b) => b.pointsBalance - a.pointsBalance);

  const cutoff21d = Date.now() - 21 * 24 * 60 * 60 * 1000;
  const inactiveClientsCount = tenantClients.filter(
    (c) => !c.lastVisitAt || c.lastVisitAt.getTime() < cutoff21d,
  ).length;

  return {
    rewards,
    balances,
    promos,
    campaigns: campaigns.map((c) => ({
      ...c,
      sentAt: c.sentAt.toISOString(),
    })),
    inactiveClientsCount,
  };
}

export async function awardLoyaltyPoints(params: {
  tenantId: string;
  clientId: string;
  points: number;
  reason: string;
  actorUserId: string;
}) {
  if (params.points <= 0) {
    throw new MarketingError("Los puntos a otorgar deben ser mayores a cero");
  }

  const [created] = await db
    .insert(loyaltyTransactions)
    .values({
      tenantId: params.tenantId,
      clientId: params.clientId,
      type: "BONUS",
      pointsDelta: params.points,
      reason: params.reason.trim() || "Puntos otorgados manualmente",
      actorUserId: params.actorUserId,
    })
    .returning();

  return created;
}

export async function redeemLoyaltyReward(params: {
  tenantId: string;
  clientId: string;
  rewardId: string;
  actorUserId: string;
}) {
  const [reward] = await db
    .select()
    .from(loyaltyRewards)
    .where(
      and(
        eq(loyaltyRewards.id, params.rewardId),
        eq(loyaltyRewards.tenantId, params.tenantId),
        eq(loyaltyRewards.isActive, true),
      ),
    )
    .limit(1);

  if (!reward) {
    throw new MarketingError("Recompensa no encontrada");
  }

  const clientTxs = await db
    .select({ pointsDelta: loyaltyTransactions.pointsDelta })
    .from(loyaltyTransactions)
    .where(
      and(
        eq(loyaltyTransactions.tenantId, params.tenantId),
        eq(loyaltyTransactions.clientId, params.clientId),
      ),
    );

  const balance = clientTxs.reduce((acc, t) => acc + t.pointsDelta, 0);
  if (balance < reward.pointsRequired) {
    throw new MarketingError(
      `Puntos insuficientes (saldo: ${balance}, requerido: ${reward.pointsRequired})`,
    );
  }

  const [tx] = await db
    .insert(loyaltyTransactions)
    .values({
      tenantId: params.tenantId,
      clientId: params.clientId,
      rewardId: reward.id,
      type: "REDEEM",
      pointsDelta: -reward.pointsRequired,
      reason: `Canje: ${reward.name}`,
      actorUserId: params.actorUserId,
    })
    .returning();

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "LOYALTY_REWARD_REDEEMED",
    entityType: "loyalty_transaction",
    entityId: tx.id,
    metadata: { clientId: params.clientId, rewardId: reward.id, points: reward.pointsRequired },
  });

  return { transaction: tx, remainingBalance: balance - reward.pointsRequired };
}

export async function createOffPeakPromotion(params: {
  tenantId: string;
  actorUserId: string;
  name: string;
  code: string;
  discountPercent: number;
  daysOfWeek: number[];
  startTime: string;
  endTime: string;
}) {
  const [created] = await db
    .insert(offPeakPromotions)
    .values({
      tenantId: params.tenantId,
      name: params.name.trim(),
      code: params.code.trim().toUpperCase(),
      discountPercent: params.discountPercent,
      daysOfWeekJson: params.daysOfWeek,
      startTime: params.startTime,
      endTime: params.endTime,
      isActive: true,
    })
    .returning();

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "OFF_PEAK_PROMO_CREATED",
    entityType: "off_peak_promotion",
    entityId: created.id,
    metadata: { code: created.code, discountPercent: created.discountPercent },
  });

  return created;
}

export async function launchMarketingCampaign(params: {
  tenantId: string;
  actorUserId: string;
  name: string;
  type: CampaignType;
  channel: CampaignChannel;
  messageBody: string;
  inactiveDays?: number;
}) {
  const tenantClients = await db
    .select()
    .from(clients)
    .where(eq(clients.tenantId, params.tenantId));

  let targetClients = tenantClients;
  if (params.type === "REACTIVATION") {
    const days = Math.max(1, params.inactiveDays ?? 21);
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const inactive = tenantClients.filter(
      (c) => !c.lastVisitAt || c.lastVisitAt.getTime() < cutoff,
    );
    // Fallback to all clients if none exceed inactive threshold in demo data? No, keep accurate count!
    targetClients = inactive;
  }

  for (const client of targetClients) {
    if (params.channel === "WHATSAPP" || params.channel === "BOTH") {
      await dispatchNotification({
        tenantId: params.tenantId,
        channel: "WHATSAPP",
        recipient: client.phone,
        template: `campaign_${params.type.toLowerCase()}`,
        payload: {
          campaignName: params.name,
          clientName: client.fullName,
          message: params.messageBody,
        },
      });
    }
    if ((params.channel === "EMAIL" || params.channel === "BOTH") && client.email) {
      await dispatchNotification({
        tenantId: params.tenantId,
        channel: "EMAIL",
        recipient: client.email,
        template: `campaign_${params.type.toLowerCase()}`,
        payload: {
          campaignName: params.name,
          clientName: client.fullName,
          message: params.messageBody,
        },
      });
    }
  }

  const [campaign] = await db
    .insert(marketingCampaigns)
    .values({
      tenantId: params.tenantId,
      name: params.name.trim(),
      type: params.type,
      channel: params.channel,
      messageBody: params.messageBody.trim(),
      recipientsCount: targetClients.length,
      status: "SENT",
      sentByUserId: params.actorUserId,
    })
    .returning();

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "MARKETING_CAMPAIGN_SENT",
    entityType: "marketing_campaign",
    entityId: campaign.id,
    metadata: {
      type: campaign.type,
      channel: campaign.channel,
      recipientsCount: campaign.recipientsCount,
    },
  });

  return campaign;
}
