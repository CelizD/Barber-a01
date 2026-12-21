import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  auditLogs,
  appointments,
  clients,
  clientEmailVerifications,
  clientHistoryClaims,
  loyaltyEnrollments,
  loyaltyPosTokens,
  loyaltyPrograms,
  loyaltyRewards,
  loyaltyTransactions,
  tenants,
  users,
  posSales,
} from "@/db/schema";
import { listApprovedClientRecords } from "@/modules/client-portal/identity";
import type { SessionPayload } from "@/lib/auth/jwt";
import { validateCoupon, GrowthError } from "./growth";
import { loyaltyTier } from "./types";
export class LoyaltyPosError extends Error {}
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
export async function availableBalance(
  tx: Pick<Tx, "execute">,
  tenantId: string,
  clientId: string,
) {
  const row = await tx.execute(
    sql`SELECT public.loyalty_available_balance(${tenantId}::uuid,${clientId}::uuid) AS balance`,
  );
  return Number(row.rows[0].balance);
}
export async function expireBalance(tx: Tx, tenantId: string, clientId: string) {
  await tx.execute(sql`SELECT public.loyalty_expire(${tenantId}::uuid,${clientId}::uuid)`);
  return availableBalance(tx, tenantId, clientId);
}
async function checkEligibility(
  tx: Tx,
  tenantId: string,
  clientId: string,
  userId: string,
  rewardId: string,
) {
  const [client] = await tx
    .select({ id: clients.id, fullName: clients.fullName })
    .from(clients)
    .where(
      and(eq(clients.tenantId, tenantId), eq(clients.id, clientId), eq(clients.userId, userId)),
    )
    .for("update");
  if (!client) throw new LoyaltyPosError("Cliente no disponible");
  const [proof] = await tx
    .select({ id: users.id })
    .from(users)
    .innerJoin(
      clientEmailVerifications,
      and(
        eq(clientEmailVerifications.userId, users.id),
        eq(clientEmailVerifications.email, users.email),
        isNotNull(clientEmailVerifications.verifiedAt),
      ),
    )
    .innerJoin(
      clientHistoryClaims,
      and(
        eq(clientHistoryClaims.userId, users.id),
        eq(clientHistoryClaims.tenantId, tenantId),
        eq(clientHistoryClaims.clientId, clientId),
        eq(clientHistoryClaims.email, users.email),
        eq(clientHistoryClaims.status, "APPROVED"),
      ),
    )
    .innerJoin(
      clients,
      and(
        eq(clients.tenantId, tenantId),
        eq(clients.id, clientId),
        eq(clients.userId, users.id),
        sql`lower(trim(${clients.email}))=${users.email}`,
      ),
    )
    .where(and(eq(users.id, userId), eq(users.role, "CLIENT"), eq(users.isActive, true)))
    .limit(1);
  const [program] = await tx
    .select()
    .from(loyaltyPrograms)
    .innerJoin(tenants, and(eq(tenants.id, loyaltyPrograms.tenantId), eq(tenants.status, "ACTIVE")))
    .where(and(eq(loyaltyPrograms.tenantId, tenantId), eq(loyaltyPrograms.isActive, true)));
  const [enrollment] = await tx
    .select()
    .from(loyaltyEnrollments)
    .where(
      and(eq(loyaltyEnrollments.tenantId, tenantId), eq(loyaltyEnrollments.clientId, clientId)),
    );
  const [reward] = await tx
    .select()
    .from(loyaltyRewards)
    .where(
      and(
        eq(loyaltyRewards.tenantId, tenantId),
        eq(loyaltyRewards.id, rewardId),
        eq(loyaltyRewards.isActive, true),
      ),
    )
    .for("share");
  if (!proof || !program || !enrollment || !reward)
    throw new LoyaltyPosError("Recompensa no disponible");
  const balance = await expireBalance(tx, tenantId, clientId);
  if (
    balance < reward.pointsRequired ||
    loyaltyTier(balance, program.loyalty_programs) < reward.minTier
  )
    throw new LoyaltyPosError("Puntos o nivel insuficientes");
  return { reward, client };
}
export async function issuePosReward(
  session: SessionPayload,
  tenantId: string,
  clientId: string,
  rewardId: string,
) {
  if (
    !(await listApprovedClientRecords(session)).some(
      (r) => r.id === clientId && r.tenantId === tenantId,
    )
  )
    throw new LoyaltyPosError("Perfil no disponible");
  return db.transaction(async (tx) => {
    const { reward } = await checkEligibility(tx, tenantId, clientId, session.sub, rewardId);
    // Invalidate previous unused codes for the client; bounded retention for untouched expired codes.
    await tx
      .delete(loyaltyPosTokens)
      .where(
        and(
          eq(loyaltyPosTokens.tenantId, tenantId),
          eq(loyaltyPosTokens.clientId, clientId),
          isNull(loyaltyPosTokens.usedSaleId),
        ),
      );
    const token = "BT-" + randomBytes(24).toString("hex");
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    await tx.insert(loyaltyPosTokens).values({
      tenantId,
      clientId,
      rewardId,
      userId: session.sub,
      tokenHash: hash(token),
      pointsRequired: reward.pointsRequired,
      discountPercent: reward.discountPercent,
      expiresAt,
    });
    return { token, expiresAt: expiresAt.toISOString() };
  });
}
type QuoteInput = {
  tenantId: string;
  clientId: string;
  token: string;
  serviceSubtotalCents: number;
};
async function validated(tx: Tx, p: QuoteInput) {
  if (
    !/^BT-[0-9a-f]{48}$/.test(p.token) ||
    !Number.isSafeInteger(p.serviceSubtotalCents) ||
    p.serviceSubtotalCents <= 0 ||
    p.serviceSubtotalCents > 2147483647
  )
    throw new LoyaltyPosError("Código o importe inválido");
  // Consistent order: client -> token -> reward; the POS transaction already owns the tenant lock.
  const [client] = await tx
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.tenantId, p.tenantId), eq(clients.id, p.clientId)))
    .for("update");
  if (!client) throw new LoyaltyPosError("Código no disponible");
  const [token] = await tx
    .select()
    .from(loyaltyPosTokens)
    .where(
      and(
        eq(loyaltyPosTokens.tokenHash, hash(p.token)),
        eq(loyaltyPosTokens.tenantId, p.tenantId),
        eq(loyaltyPosTokens.clientId, p.clientId),
        isNull(loyaltyPosTokens.usedSaleId),
        sql`${loyaltyPosTokens.expiresAt}>clock_timestamp()`,
      ),
    )
    .for("update");
  if (!token) throw new LoyaltyPosError("Código no disponible o vencido");
  const { reward } = await checkEligibility(
    tx,
    p.tenantId,
    p.clientId,
    token.userId,
    token.rewardId,
  );
  if (
    reward.pointsRequired !== token.pointsRequired ||
    reward.discountPercent !== token.discountPercent
  )
    throw new LoyaltyPosError("Recompensa modificada; solicita otro código");
  const discountCents = Math.floor((p.serviceSubtotalCents * reward.discountPercent) / 100);
  if (discountCents <= 0) throw new LoyaltyPosError("Descuento no aplicable");
  return { token, reward, discountCents };
}
export async function quotePosReward(
  p: Omit<QuoteInput, "clientId"> & { clientId?: string | null; appointmentId?: string | null },
) {
  return db.transaction(async (tx) => {
    if (p.appointmentId) {
      const [a] = await tx
        .select()
        .from(appointments)
        .where(and(eq(appointments.tenantId, p.tenantId), eq(appointments.id, p.appointmentId)));
      if (
        !a ||
        a.depositCents > 0 ||
        a.priceCents !== p.serviceSubtotalCents ||
        ["CANCELLED", "NO_SHOW"].includes(a.status)
      )
        throw new LoyaltyPosError("Cita no elegible");
      if (p.clientId && p.clientId !== a.clientId)
        throw new LoyaltyPosError("Cliente no coincide con la cita");
      const [existing] = await tx
        .select({ id: posSales.id })
        .from(posSales)
        .where(and(eq(posSales.tenantId, p.tenantId), eq(posSales.appointmentId, a.id)))
        .limit(1);
      if (existing) throw new LoyaltyPosError("La cita ya tiene una venta registrada");
      p = { ...p, clientId: a.clientId };
    }
    if (!p.clientId) throw new LoyaltyPosError("Selecciona el cliente de la venta");
    if (p.token.startsWith("BC-")) {
      try {
        return await validateCoupon(tx, { ...p, clientId: p.clientId });
      } catch (e) {
        if (e instanceof GrowthError) throw new LoyaltyPosError(e.message);
        throw e;
      }
    }
    const { token, reward, discountCents } = await validated(tx, { ...p, clientId: p.clientId });
    return {
      discountCents,
      rewardName: reward.name,
      pointsRequired: reward.pointsRequired,
      kind: "REWARD" as const,
      expiresAt: token.expiresAt.toISOString(),
    };
  });
}
export async function redeemPosReward(
  tx: Tx,
  p: QuoteInput & { saleId: string; cashierUserId: string },
) {
  if (p.token.startsWith("BC-")) {
    try {
      return (await validateCoupon(tx, p, p.saleId, p.cashierUserId)).discountCents;
    } catch (e) {
      if (e instanceof GrowthError) throw new LoyaltyPosError(e.message);
      throw e;
    }
  }
  const { token, reward, discountCents } = await validated(tx, p);
  const [movement] = await tx
    .insert(loyaltyTransactions)
    .values({
      tenantId: p.tenantId,
      clientId: p.clientId,
      rewardId: reward.id,
      type: "REDEEM",
      pointsDelta: -reward.pointsRequired,
      reason: `Canje en caja: ${reward.name}`,
      sourceSaleId: p.saleId,
      actorUserId: p.cashierUserId,
    })
    .returning();
  await tx
    .update(loyaltyPosTokens)
    .set({ usedSaleId: p.saleId })
    .where(eq(loyaltyPosTokens.id, token.id));
  await tx.execute(sql`INSERT INTO public.loyalty_pos_redemptions(tenant_id,sale_id,client_id,actor_user_id,kind,source_id,benefit_name,points_spent,discount_cents)
    VALUES(${p.tenantId}::uuid,${p.saleId}::uuid,${p.clientId}::uuid,${p.cashierUserId}::uuid,'REWARD',${token.id}::uuid,${reward.name},${reward.pointsRequired},${discountCents})`);
  await tx.insert(auditLogs).values({
    tenantId: p.tenantId,
    actorUserId: p.cashierUserId,
    action: "LOYALTY_POS_REDEEMED",
    entityType: "loyalty_transaction",
    entityId: movement.id,
    metadataJson: {
      saleId: p.saleId,
      rewardId: reward.id,
      discountCents,
      points: reward.pointsRequired,
    },
  });
  return discountCents;
}
