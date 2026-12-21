import { assertCommercialFeature } from "@/modules/billing/commercial-access";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  clients,
  loyaltyPrograms,
  auditLogs,
  loyaltyRewards,
  loyaltyTransactions,
  marketingCampaigns,
  offPeakPromotions,
  type CampaignChannel,
  type CampaignType,
} from "@/db/schema";
import { dispatchNotification } from "@/lib/integrations/notifications";
import { expireBalance } from "@/modules/loyalty/pos";
import { loyaltyTier } from "@/modules/loyalty/types";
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
  tier: number;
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
  const [rewards, txs, tenantClients, promos, campaigns, programs] = await Promise.all([
    db
      .select()
      .from(loyaltyRewards)
      .where(and(eq(loyaltyRewards.tenantId, tenantId), eq(loyaltyRewards.isActive, true))),
    db
      .select({
        clientId: clients.id,
        points: sql<string>`public.loyalty_available_balance(${clients.tenantId},${clients.id})`,
      })
      .from(clients)
      .where(eq(clients.tenantId, tenantId)),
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
    db.select().from(loyaltyPrograms).where(eq(loyaltyPrograms.tenantId, tenantId)),
  ]);

  const pointsByClient = new Map<string, number>();
  for (const tx of txs) {
    pointsByClient.set(tx.clientId, Number(tx.points));
  }

  const balances: ClientLoyaltyBalance[] = tenantClients
    .map((c) => ({
      clientId: c.id,
      fullName: c.fullName,
      phone: c.phone,
      email: c.email,
      visitsCount: c.visitsCount,
      pointsBalance: Math.max(0, pointsByClient.get(c.id) ?? 0),
      tier: loyaltyTier(pointsByClient.get(c.id) ?? 0, programs[0]),
      lastVisitAt: c.lastVisitAt ? c.lastVisitAt.toISOString() : null,
    }))
    .sort((a, b) => b.pointsBalance - a.pointsBalance);

  const cutoff21d = Date.now() - 21 * 24 * 60 * 60 * 1000;
  const inactiveClientsCount = tenantClients.filter(
    (c) => !c.lastVisitAt || c.lastVisitAt.getTime() < cutoff21d,
  ).length;

  return {
    rewards,
    program: programs[0] ?? null,
    balances,
    promos,
    campaigns: campaigns.map((c) => ({
      ...c,
      sentAt: c.sentAt.toISOString(),
    })),
    inactiveClientsCount,
  };
}

type LoyaltyAction = {
  tenantId: string;
  clientId: string;
  actorUserId: string;
  requestId?: string;
};
async function lockLoyaltyClient(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  p: LoyaltyAction,
) {
  const [client] = await tx
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, p.clientId), eq(clients.tenantId, p.tenantId)))
    .for("update");
  if (!client) throw new MarketingError("Cliente no encontrado");
}
export async function awardLoyaltyPoints(
  params: LoyaltyAction & { points: number; reason: string },
) {
  if (!Number.isInteger(params.points) || params.points <= 0 || params.points > 10000)
    throw new MarketingError("Los puntos deben estar entre 1 y 10000");
  return db.transaction(async (tx) => {
    await lockLoyaltyClient(tx, params);
    const reason = params.reason.trim() || "Puntos otorgados manualmente";
    if (params.requestId) {
      const [prior] = await tx
        .select()
        .from(loyaltyTransactions)
        .where(
          and(
            eq(loyaltyTransactions.tenantId, params.tenantId),
            eq(loyaltyTransactions.requestId, params.requestId),
          ),
        );
      if (prior) {
        if (
          prior.type !== "BONUS" ||
          prior.clientId !== params.clientId ||
          prior.actorUserId !== params.actorUserId ||
          prior.pointsDelta !== params.points ||
          prior.reason !== reason
        )
          throw new MarketingError("Solicitud ya utilizada");
        return prior;
      }
    }
    const [created] = await tx
      .insert(loyaltyTransactions)
      .values({
        tenantId: params.tenantId,
        clientId: params.clientId,
        type: "BONUS",
        pointsDelta: params.points,
        reason,
        actorUserId: params.actorUserId,
        requestId: params.requestId,
      })
      .returning();
    await tx.insert(auditLogs).values({
      tenantId: params.tenantId,
      actorUserId: params.actorUserId,
      action: "LOYALTY_POINTS_AWARDED",
      entityType: "loyalty_transaction",
      entityId: created.id,
      metadataJson: { clientId: params.clientId, points: params.points },
    });
    return created;
  });
}
export async function redeemLoyaltyReward(params: LoyaltyAction & { rewardId: string }) {
  return db.transaction(async (tx) => {
    await lockLoyaltyClient(tx, params);
    const balance = await expireBalance(tx, params.tenantId, params.clientId);
    if (params.requestId) {
      const [prior] = await tx
        .select()
        .from(loyaltyTransactions)
        .where(
          and(
            eq(loyaltyTransactions.tenantId, params.tenantId),
            eq(loyaltyTransactions.requestId, params.requestId),
          ),
        );
      if (prior) {
        if (
          prior.type !== "REDEEM" ||
          prior.clientId !== params.clientId ||
          prior.actorUserId !== params.actorUserId ||
          prior.rewardId !== params.rewardId
        )
          throw new MarketingError("Solicitud ya utilizada");
        return { transaction: prior, remainingBalance: balance };
      }
    }
    const [reward] = await tx
      .select()
      .from(loyaltyRewards)
      .where(
        and(
          eq(loyaltyRewards.id, params.rewardId),
          eq(loyaltyRewards.tenantId, params.tenantId),
          eq(loyaltyRewards.isActive, true),
        ),
      )
      .for("share");
    if (!reward) throw new MarketingError("Recompensa no encontrada");
    const [program] = await tx
      .select()
      .from(loyaltyPrograms)
      .where(eq(loyaltyPrograms.tenantId, params.tenantId));
    if (reward.minTier > loyaltyTier(balance, program))
      throw new MarketingError("Nivel de fidelización insuficiente");
    if (balance < reward.pointsRequired) throw new MarketingError("Puntos insuficientes");
    const [movement] = await tx
      .insert(loyaltyTransactions)
      .values({
        tenantId: params.tenantId,
        clientId: params.clientId,
        rewardId: reward.id,
        type: "REDEEM",
        pointsDelta: -reward.pointsRequired,
        reason: `Canje: ${reward.name}`,
        actorUserId: params.actorUserId,
        requestId: params.requestId,
      })
      .returning();
    await tx.insert(auditLogs).values({
      tenantId: params.tenantId,
      actorUserId: params.actorUserId,
      action: "LOYALTY_REWARD_REDEEMED",
      entityType: "loyalty_transaction",
      entityId: movement.id,
      metadataJson: {
        clientId: params.clientId,
        rewardId: reward.id,
        points: reward.pointsRequired,
      },
    });
    return { transaction: movement, remainingBalance: balance - reward.pointsRequired };
  });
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
  await assertCommercialFeature(params.tenantId, "advanced_promotions");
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
  await assertCommercialFeature(params.tenantId, "loyalty_campaigns");
  if (process.env.NOTIFICATIONS_MODE === "live") throw new MarketingError("Usa campañas de fidelización con consentimiento por canal para envíos reales");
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
