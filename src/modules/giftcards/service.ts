import { assertCommercialFeature } from "@/modules/billing/commercial-access";
import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import {
  auditLogs,
  giftCardRedemptions,
  giftCards,
  prepaidPackagePlans,
  services,
  tenants,
  type GiftCardStatus,
  type GiftCardType,
  type RedemptionChannel,
} from "@/db/schema";
import { recordAuditLog } from "@/lib/audit";

import { GiftCardError, prepaidDiscount, restoredVoucherValues } from "./policy";
export { GiftCardError } from "./policy";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function normalizeGiftCardCode(code: string): string {
  return code.trim().toUpperCase().replace(/\s+/g, "");
}

export function generateGiftCardCode(prefix = "VRN"): string {
  const bytes = randomBytes(8);
  let raw = "";
  for (let i = 0; i < 8; i++) {
    raw += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `${prefix}-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export interface PackagePlanItem {
  id: string;
  name: string;
  description: string | null;
  serviceId: string | null;
  serviceName: string | null;
  totalCredits: number;
  priceCents: number;
  validityDays: number;
  isActive: boolean;
  createdAt: string;
}

export interface GiftCardItem {
  id: string;
  code: string;
  type: GiftCardType;
  title: string;
  serviceId: string | null;
  serviceName: string | null;
  initialBalanceCents: number;
  remainingBalanceCents: number;
  totalCredits: number;
  remainingCredits: number;
  purchaserName: string | null;
  recipientName: string;
  recipientEmail: string | null;
  recipientPhone: string | null;
  status: GiftCardStatus;
  expiresAt: string | null;
  notes: string | null;
  createdAt: string;
}

export interface GiftCardRedemptionItem {
  id: string;
  giftCardId: string;
  code: string;
  title: string;
  channel: RedemptionChannel;
  amountCents: number;
  creditsUsed: number;
  reversedAt: string | null;
  notes: string | null;
  createdAt: string;
}

export interface GiftCardValidationResult {
  giftCardId: string;
  code: string;
  type: GiftCardType;
  title: string;
  remainingBalanceCents: number;
  remainingCredits: number;
  serviceId: string | null;
  serviceName: string | null;
  discountCents: number;
  creditsToUse: number;
  expiresAt: string | null;
}

type DbLike = Pick<typeof db, "select" | "insert" | "update">;

function computeDiscountForCard(params: {
  card: typeof giftCards.$inferSelect;
  targetAmountCents: number;
  serviceId?: string | null;
  /** Portion of the target that is a service. Defaults to the whole target. */
  serviceAmountCents?: number;
}): { discountCents: number; creditsToUse: number } {
  const { card, targetAmountCents, serviceId } = params;

  if (card.status !== "ACTIVE") {
    throw new GiftCardError(
      card.status === "DEPLETED"
        ? "Este código ya fue canjeado en su totalidad"
        : card.status === "CANCELLED"
          ? "Este código fue cancelado"
          : "Este código ha expirado",
    );
  }

  if (card.expiresAt && card.expiresAt.getTime() < Date.now()) {
    throw new GiftCardError("Este código ha expirado");
  }

  const safeTarget = Math.max(0, targetAmountCents);

  if (card.type === "PREPAID_PACKAGE") {
    return prepaidDiscount({
      packageServiceId: card.serviceId,
      serviceId,
      remainingCredits: card.remainingCredits,
      targetAmountCents,
      serviceAmountCents: params.serviceAmountCents,
    });
  }

  // GIFT_CARD (monetary balance)
  if (card.remainingBalanceCents <= 0) {
    throw new GiftCardError("Esta tarjeta de regalo ya no tiene saldo disponible");
  }
  return {
    discountCents: Math.min(card.remainingBalanceCents, safeTarget),
    creditsToUse: 0,
  };
}

async function requireTenantService(
  executor: Pick<typeof db, "select">,
  tenantId: string,
  serviceId: string,
) {
  const [service] = await executor.select({ id: services.id })
    .from(services).where(and(eq(services.id, serviceId), eq(services.tenantId, tenantId), eq(services.isActive, true))).limit(1);
  if (!service) throw new GiftCardError("Servicio no disponible en esta barbería");
}

async function requirePrepaidService(executor: Pick<typeof db, "select">, card: typeof giftCards.$inferSelect, serviceId?: string | null) {
  if (card.type === "PREPAID_PACKAGE" && serviceId) await requireTenantService(executor, card.tenantId, serviceId);
}

export async function validateGiftCardByTenantId(params: {
  tenantId: string;
  code: string;
  targetAmountCents: number;
  serviceId?: string | null;
  serviceAmountCents?: number;
}): Promise<GiftCardValidationResult> {
  const normalized = normalizeGiftCardCode(params.code);
  if (!normalized) {
    throw new GiftCardError("Ingresa un código de tarjeta o paquete");
  }

  const [row] = await db
    .select({
      card: giftCards,
      serviceName: services.name,
    })
    .from(giftCards)
    .leftJoin(services, and(eq(services.id, giftCards.serviceId), eq(giftCards.tenantId, services.tenantId)))
    .where(and(eq(giftCards.tenantId, params.tenantId), eq(giftCards.code, normalized)))
    .limit(1);

  if (!row) {
    throw new GiftCardError("Código no encontrado en esta barbería");
  }

  await requirePrepaidService(db, row.card, params.serviceId);
  const { discountCents, creditsToUse } = computeDiscountForCard({
    card: row.card,
    targetAmountCents: params.targetAmountCents,
    serviceId: params.serviceId,
    serviceAmountCents: params.serviceAmountCents,
  });

  return {
    giftCardId: row.card.id,
    code: row.card.code,
    type: row.card.type,
    title: row.card.title,
    remainingBalanceCents: row.card.remainingBalanceCents,
    remainingCredits: row.card.remainingCredits,
    serviceId: row.card.serviceId,
    serviceName: row.serviceName ?? null,
    discountCents,
    creditsToUse,
    expiresAt: row.card.expiresAt ? row.card.expiresAt.toISOString() : null,
  };
}

export async function validateGiftCardByTenantSlug(params: {
  tenantSlug: string;
  code: string;
  targetAmountCents: number;
  serviceId?: string | null;
}): Promise<GiftCardValidationResult> {
  const [tenant] = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(and(eq(tenants.slug, params.tenantSlug), eq(tenants.status, "ACTIVE")))
    .limit(1);

  if (!tenant) {
    throw new GiftCardError("Barbería no encontrada");
  }

  return validateGiftCardByTenantId({
    tenantId: tenant.id,
    code: params.code,
    targetAmountCents: params.targetAmountCents,
    serviceId: params.serviceId,
  });
}

export async function redeemGiftCardInTx(
  tx: DbLike,
  params: {
    tenantId: string;
    code: string;
    targetAmountCents: number;
    serviceId?: string | null;
    serviceAmountCents?: number;
    channel: RedemptionChannel;
    appointmentId?: string | null;
    posSaleId?: string | null;
    actorUserId?: string | null;
    notes?: string | null;
  },
) {
  const normalized = normalizeGiftCardCode(params.code);
  if (!normalized) {
    throw new GiftCardError("Código inválido");
  }

  const [card] = await tx
    .select()
    .from(giftCards)
    .where(and(eq(giftCards.tenantId, params.tenantId), eq(giftCards.code, normalized)))
    .limit(1).for("update");

  if (!card) {
    throw new GiftCardError("Código de tarjeta o paquete no encontrado");
  }

  await requirePrepaidService(tx, card, params.serviceId);
  const { discountCents, creditsToUse } = computeDiscountForCard({
    card,
    targetAmountCents: params.targetAmountCents,
    serviceId: params.serviceId,
    serviceAmountCents: params.serviceAmountCents,
  });

  if (discountCents <= 0) throw new GiftCardError("El canje no puede tener importe cero");
  const nextBalance =
    card.type === "GIFT_CARD"
      ? Math.max(0, card.remainingBalanceCents - discountCents)
      : card.remainingBalanceCents;
  const nextCredits =
    card.type === "PREPAID_PACKAGE"
      ? Math.max(0, card.remainingCredits - creditsToUse)
      : card.remainingCredits;

  const isDepleted =
    card.type === "GIFT_CARD" ? nextBalance <= 0 : nextCredits <= 0;

  await tx
    .update(giftCards)
    .set({
      remainingBalanceCents: nextBalance,
      remainingCredits: nextCredits,
      status: isDepleted ? "DEPLETED" : "ACTIVE",
      updatedAt: new Date(),
    })
    .where(and(eq(giftCards.id,card.id),eq(giftCards.tenantId,params.tenantId)));

  const [redemption] = await tx
    .insert(giftCardRedemptions)
    .values({
      tenantId: params.tenantId,
      giftCardId: card.id,
      appointmentId: params.appointmentId ?? null,
      posSaleId: params.posSaleId ?? null,
      channel: params.channel,
      amountCents: discountCents,
      creditsUsed: creditsToUse,
      notes: params.notes?.trim() || null,
      actorUserId: params.actorUserId ?? null,
    })
    .returning({ id: giftCardRedemptions.id });

  if (card.type === "PREPAID_PACKAGE") {
    await tx.insert(auditLogs).values({ tenantId: params.tenantId, actorUserId: params.actorUserId ?? null,
      action: "PREPAID_SERVICE_REDEEMED", entityType: "gift_card_redemption", entityId: redemption.id,
      metadataJson: { serviceId: params.serviceId, channel: params.channel, amountCents: discountCents, creditsUsed: creditsToUse } });
  }

  return {
    redemptionId: redemption.id,
    giftCardId: card.id,
    code: card.code,
    type: card.type,
    title: card.title,
    discountCents,
    creditsUsed: creditsToUse,
    remainingBalanceCents: nextBalance,
    remainingCredits: nextCredits,
    status: (isDepleted ? "DEPLETED" : "ACTIVE") as GiftCardStatus,
  };
}

/** Returns the value redeemed at booking time when that appointment is cancelled.
 * Caller holds the appointment row lock in the same transaction. POS redemptions
 * are reversed by the payment cancellation flow, never here. */
export async function restoreBookingRedemptionsInTx(
  tx: DbLike,
  params: { tenantId: string; appointmentId: string; actorUserId?: string | null; at: Date },
): Promise<void> {
  const redemptions = await tx
    .select()
    .from(giftCardRedemptions)
    .where(and(
      eq(giftCardRedemptions.tenantId, params.tenantId),
      eq(giftCardRedemptions.appointmentId, params.appointmentId),
      eq(giftCardRedemptions.channel, "BOOKING"),
      isNull(giftCardRedemptions.posSaleId),
      isNull(giftCardRedemptions.reversedAt),
    ))
    .orderBy(giftCardRedemptions.giftCardId, giftCardRedemptions.id)
    .for("update");

  for (const redemption of redemptions) {
    const [card] = await tx
      .select()
      .from(giftCards)
      .where(and(eq(giftCards.id, redemption.giftCardId), eq(giftCards.tenantId, params.tenantId)))
      .for("update");
    if (!card) throw new GiftCardError("Canje sin tarjeta del mismo tenant; requiere conciliación");
    const restored = restoredVoucherValues(card, redemption, params.at);
    await tx
      .update(giftCards)
      .set({ ...restored, updatedAt: params.at })
      .where(and(eq(giftCards.id, card.id), eq(giftCards.tenantId, params.tenantId)));
    await tx
      .update(giftCardRedemptions)
      .set({ reversedAt: params.at, reversedByUserId: params.actorUserId ?? null })
      .where(and(eq(giftCardRedemptions.id, redemption.id), eq(giftCardRedemptions.tenantId, params.tenantId), isNull(giftCardRedemptions.reversedAt)));
    await tx.insert(auditLogs).values({ tenantId: params.tenantId, actorUserId: params.actorUserId ?? null,
      action: "BOOKING_VOUCHER_REVERSED", entityType: "gift_card_redemption", entityId: redemption.id,
      metadataJson: { appointmentId: params.appointmentId, amountCents: redemption.amountCents, creditsUsed: redemption.creditsUsed } });
  }
}

export async function createPackagePlan(params: {
  tenantId: string;
  actorUserId: string;
  name: string;
  description?: string | null;
  serviceId?: string | null;
  totalCredits: number;
  priceCents: number;
  validityDays?: number;
}) {
  await assertCommercialFeature(params.tenantId, "giftcards");
  if (params.totalCredits < 1 || params.totalCredits > 100) {
    throw new GiftCardError("Los usos del paquete deben estar entre 1 y 100");
  }
  if (params.priceCents <= 0) {
    throw new GiftCardError("El precio del paquete debe ser mayor a cero");
  }

  if (params.serviceId) await requireTenantService(db, params.tenantId, params.serviceId);
  const [plan] = await db
    .insert(prepaidPackagePlans)
    .values({
      tenantId: params.tenantId,
      name: params.name.trim(),
      description: params.description?.trim() || null,
      serviceId: params.serviceId || null,
      totalCredits: params.totalCredits,
      priceCents: params.priceCents,
      validityDays: Math.max(7, Math.min(730, params.validityDays ?? 180)),
      isActive: true,
    })
    .returning();

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "prepaid_package.plan_created",
    entityType: "prepaid_package_plan",
    entityId: plan.id,
    metadata: { name: plan.name, totalCredits: plan.totalCredits, priceCents: plan.priceCents },
  });

  return plan;
}

export async function togglePackagePlan(params: {
  tenantId: string;
  planId: string;
  isActive: boolean;
}) {
  if (params.isActive) await assertCommercialFeature(params.tenantId, "giftcards");
  const [updated] = await db
    .update(prepaidPackagePlans)
    .set({ isActive: params.isActive })
    .where(
      and(
        eq(prepaidPackagePlans.id, params.planId),
        eq(prepaidPackagePlans.tenantId, params.tenantId),
      ),
    )
    .returning();

  if (!updated) {
    throw new GiftCardError("Paquete no encontrado");
  }
  return updated;
}

export async function issueGiftCard(params: {
  tenantId: string;
  actorUserId: string;
  type: GiftCardType;
  packagePlanId?: string | null;
  serviceId?: string | null;
  title?: string | null;
  amountCents?: number;
  totalCredits?: number;
  validityDays?: number | null;
  purchaserName?: string | null;
  recipientName: string;
  recipientEmail?: string | null;
  recipientPhone?: string | null;
  notes?: string | null;
}) {
  await assertCommercialFeature(params.tenantId, "giftcards");
  let title = params.title?.trim() || "";
  let initialBalanceCents = 0;
  let totalCredits = 0;
  let serviceId: string | null = params.serviceId || null;
  let packagePlanId: string | null = null;
  let validityDays = params.validityDays ?? 180;

  if (params.type === "GIFT_CARD") {
    const amount = params.amountCents ?? 0;
    if (amount <= 0) {
      throw new GiftCardError("El monto de la tarjeta de regalo debe ser mayor a cero");
    }
    initialBalanceCents = amount;
    if (!title) {
      title = `Tarjeta de Regalo`;
    }
  } else {
    if (params.packagePlanId) {
      const [plan] = await db
        .select()
        .from(prepaidPackagePlans)
        .where(
          and(
            eq(prepaidPackagePlans.id, params.packagePlanId),
            eq(prepaidPackagePlans.tenantId, params.tenantId),
            eq(prepaidPackagePlans.isActive, true),
          ),
        )
        .limit(1);
      if (!plan) {
        throw new GiftCardError("Plan de paquete prepagado no encontrado");
      }
      packagePlanId = plan.id;
      serviceId = plan.serviceId;
      totalCredits = plan.totalCredits;
      title = title || plan.name;
      validityDays = params.validityDays ?? plan.validityDays;
    } else {
      const credits = params.totalCredits ?? 0;
      if (credits < 1) {
        throw new GiftCardError("Indica el número de usos del paquete prepagado");
      }
      totalCredits = credits;
      title = title || `Paquete de ${credits} servicios`;
    }
  }

  if (serviceId) await requireTenantService(db, params.tenantId, serviceId);
  const expiresAt =
    validityDays && validityDays > 0
      ? new Date(Date.now() + validityDays * 24 * 60 * 60 * 1000)
      : null;

  const prefix = params.type === "PREPAID_PACKAGE" ? "PKG" : "GFT";
  let code = generateGiftCardCode(prefix);

  // Ensure uniqueness within tenant
  for (let attempt = 0; attempt < 5; attempt++) {
    const [existing] = await db
      .select({ id: giftCards.id })
      .from(giftCards)
      .where(and(eq(giftCards.tenantId, params.tenantId), eq(giftCards.code, code)))
      .limit(1);
    if (!existing) break;
    code = generateGiftCardCode(prefix);
  }

  const [created] = await db
    .insert(giftCards)
    .values({
      tenantId: params.tenantId,
      code,
      type: params.type,
      packagePlanId,
      serviceId,
      title,
      initialBalanceCents,
      remainingBalanceCents: initialBalanceCents,
      totalCredits,
      remainingCredits: totalCredits,
      purchaserName: params.purchaserName?.trim() || null,
      recipientName: params.recipientName.trim(),
      recipientEmail: params.recipientEmail?.trim().toLowerCase() || null,
      recipientPhone: params.recipientPhone?.trim() || null,
      status: "ACTIVE",
      expiresAt,
      notes: params.notes?.trim() || null,
    })
    .returning();

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "gift_card.issued",
    entityType: "gift_card",
    entityId: created.id,
    metadata: {
      code: created.code,
      type: created.type,
      initialBalanceCents: created.initialBalanceCents,
      totalCredits: created.totalCredits,
      recipientName: created.recipientName,
    },
  });

  return created;
}

export async function updateGiftCardStatus(params: {
  tenantId: string;
  cardId: string;
  status: "ACTIVE" | "CANCELLED";
  actorUserId: string;
}) {
  const updated=await db.transaction(async tx=>{
  const [existing] = await tx
    .select()
    .from(giftCards)
    .where(and(eq(giftCards.id, params.cardId), eq(giftCards.tenantId, params.tenantId)))
    .limit(1).for("update");

  if (!existing) {
    throw new GiftCardError("Tarjeta o paquete no encontrado");
  }

  if (params.status === "ACTIVE") {
    const hasValue =
      existing.type === "GIFT_CARD"
        ? existing.remainingBalanceCents > 0
        : existing.remainingCredits > 0;
    if (!hasValue) {
      throw new GiftCardError("No se puede reactivar un código sin saldo ni usos restantes");
    }
  }

  const [saved] = await tx
    .update(giftCards)
    .set({ status: params.status, updatedAt: new Date() })
    .where(and(eq(giftCards.id,existing.id),eq(giftCards.tenantId,params.tenantId)))
    .returning();

  return saved;
  });
  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "gift_card.status_updated",
    entityType: "gift_card",
    entityId: updated.id,
    metadata: { code: updated.code, status: params.status },
  });

  return updated;
}

export async function listGiftCardOverview(tenantId: string): Promise<{
  plans: PackagePlanItem[];
  cards: GiftCardItem[];
  recentRedemptions: GiftCardRedemptionItem[];
}> {
  const [planRows, cardRows, redemptionRows] = await Promise.all([
    db
      .select({
        plan: prepaidPackagePlans,
        serviceName: services.name,
      })
      .from(prepaidPackagePlans)
      .leftJoin(services, and(eq(services.id, prepaidPackagePlans.serviceId), eq(prepaidPackagePlans.tenantId, services.tenantId)))
      .where(eq(prepaidPackagePlans.tenantId, tenantId))
      .orderBy(desc(prepaidPackagePlans.createdAt)),
    db
      .select({
        card: giftCards,
        serviceName: services.name,
      })
      .from(giftCards)
      .leftJoin(services, and(eq(services.id, giftCards.serviceId), eq(giftCards.tenantId, services.tenantId)))
      .where(eq(giftCards.tenantId, tenantId))
      .orderBy(desc(giftCards.createdAt))
      .limit(100),
    db
      .select({
        redemption: giftCardRedemptions,
        code: giftCards.code,
        title: giftCards.title,
      })
      .from(giftCardRedemptions)
      .innerJoin(giftCards, and(eq(giftCards.id,giftCardRedemptions.giftCardId),eq(giftCards.tenantId,giftCardRedemptions.tenantId)))
      .where(eq(giftCardRedemptions.tenantId, tenantId))
      .orderBy(desc(giftCardRedemptions.createdAt))
      .limit(40),
  ]);

  return {
    plans: planRows.map((r) => ({
      id: r.plan.id,
      name: r.plan.name,
      description: r.plan.description,
      serviceId: r.plan.serviceId,
      serviceName: r.serviceName ?? null,
      totalCredits: r.plan.totalCredits,
      priceCents: r.plan.priceCents,
      validityDays: r.plan.validityDays,
      isActive: r.plan.isActive,
      createdAt: r.plan.createdAt.toISOString(),
    })),
    cards: cardRows.map((r) => ({
      id: r.card.id,
      code: r.card.code,
      type: r.card.type,
      title: r.card.title,
      serviceId: r.card.serviceId,
      serviceName: r.serviceName ?? null,
      initialBalanceCents: r.card.initialBalanceCents,
      remainingBalanceCents: r.card.remainingBalanceCents,
      totalCredits: r.card.totalCredits,
      remainingCredits: r.card.remainingCredits,
      purchaserName: r.card.purchaserName,
      recipientName: r.card.recipientName,
      recipientEmail: r.card.recipientEmail,
      recipientPhone: r.card.recipientPhone,
      status: r.card.status,
      expiresAt: r.card.expiresAt ? r.card.expiresAt.toISOString() : null,
      notes: r.card.notes,
      createdAt: r.card.createdAt.toISOString(),
    })),
    recentRedemptions: redemptionRows.map((r) => ({
      id: r.redemption.id,
      giftCardId: r.redemption.giftCardId,
      code: r.code,
      title: r.title,
      channel: r.redemption.channel,
      amountCents: r.redemption.amountCents,
      creditsUsed: r.redemption.creditsUsed,
      reversedAt:r.redemption.reversedAt?.toISOString()??null,
      notes: r.redemption.notes,
      createdAt: r.redemption.createdAt.toISOString(),
    })),
  };
}
