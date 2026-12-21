import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  auditLogs,
  clients,
  loyaltyEnrollments,
  loyaltyPrograms,
  loyaltyRewards,
  loyaltyTransactions,
  tenants,
} from "@/db/schema";
import { listApprovedClientRecords } from "@/modules/client-portal/identity";
import type { SessionPayload } from "@/lib/auth/jwt";

import { loyaltyTier, type ProgramInput } from "./types";

export class LoyaltyError extends Error {}

export async function configureProgram(tenantId: string, actorUserId: string, input: ProgramInput) {
  if (
    !["VISIT", "SPEND"].includes(input.mode) ||
    !Number.isInteger(input.points) ||
    input.points < 1 ||
    input.points > 100 ||
    !Number.isInteger(input.spendStepCents) ||
    input.spendStepCents < 100 ||
    input.spendStepCents > 100000000
  )
    throw new LoyaltyError("Reglas de puntos inválidas");
  const silverPoints = input.silverPoints ?? 100,
    goldPoints = input.goldPoints ?? 300,
    vipPoints = input.vipPoints ?? 600,
    expiryDays = input.expiryDays ?? 0;
  if (
    ![silverPoints, goldPoints, vipPoints, expiryDays].every(Number.isInteger) ||
    silverPoints <= 0 ||
    silverPoints >= goldPoints ||
    goldPoints >= vipPoints ||
    vipPoints > 1000000 ||
    expiryDays < 0 ||
    expiryDays > 3650
  )
    throw new LoyaltyError("Niveles o caducidad inválidos");
  return db.transaction(async (tx) => {
    const [tenant] = await tx
      .select({ id: tenants.id })
      .from(tenants)
      .where(and(eq(tenants.id, tenantId), eq(tenants.status, "ACTIVE")))
      .for("update");
    if (!tenant) throw new LoyaltyError("Barbería no disponible");
    const [program] = await tx
      .insert(loyaltyPrograms)
      .values({ tenantId, ...input, silverPoints, goldPoints, vipPoints, expiryDays })
      .onConflictDoUpdate({
        target: loyaltyPrograms.tenantId,
        set: { ...input, silverPoints, goldPoints, vipPoints, expiryDays, updatedAt: new Date() },
      })
      .returning();
    await tx.insert(auditLogs).values({
      tenantId,
      actorUserId,
      action: "LOYALTY_PROGRAM_UPDATED",
      entityType: "loyalty_program",
      entityId: tenantId,
      metadataJson: input,
    });
    return program;
  });
}

export async function enrollClient(session: SessionPayload, tenantId: string, clientId: string) {
  const records = await listApprovedClientRecords(session);
  if (!records.some((r) => r.tenantId === tenantId && r.id === clientId))
    throw new LoyaltyError("Perfil no disponible");
  return db.transaction(async (tx) => {
    const [p] = await tx
      .select()
      .from(loyaltyPrograms)
      .where(and(eq(loyaltyPrograms.tenantId, tenantId), eq(loyaltyPrograms.isActive, true)))
      .for("share");
    if (!p) throw new LoyaltyError("Programa no disponible");
    const [c] = await tx
      .select({ id: clients.id })
      .from(clients)
      .where(
        and(
          eq(clients.id, clientId),
          eq(clients.tenantId, tenantId),
          eq(clients.userId, session.sub),
        ),
      )
      .for("update");
    if (!c) throw new LoyaltyError("Perfil no disponible");
    await tx.insert(loyaltyEnrollments).values({ tenantId, clientId }).onConflictDoNothing();
    return { enrolled: true };
  });
}

export interface LoyaltyWallet {
  tenantId: string;
  clientId: string;
  shopName: string;
  currency: string;
  enrolled: boolean;
  program: ProgramInput | null;
  balance: number;
  preferences: {
    campaignOptIn: boolean;
    birthMonth: number | null;
    birthDay: number | null;
  } | null;
  notices: { id: string; kind: string; points: number; createdAt: string }[];
  expiringPoints: number;
  expiryNoticeDays: number;
  tier: number;
  rewards: {
    id: string;
    name: string;
    pointsRequired: number;
    discountPercent: number;
    minTier: number;
  }[];
  history: { id: string; pointsDelta: number; reason: string; createdAt: string }[];
}
export async function listWallets(session: SessionPayload): Promise<LoyaltyWallet[]> {
  const records = await listApprovedClientRecords(session);
  return Promise.all(
    records.map(async (rec) => {
      const filter = and(
        eq(loyaltyTransactions.tenantId, rec.tenantId),
        eq(loyaltyTransactions.clientId, rec.id),
      );
      const [
        [shop],
        [program],
        [membership],
        [balance],
        history,
        rewards,
        preferences,
        notices,
        expiring,
      ] = await Promise.all([
        db
          .select({ name: tenants.name, currency: tenants.currency })
          .from(tenants)
          .where(eq(tenants.id, rec.tenantId)),
        db.select().from(loyaltyPrograms).where(eq(loyaltyPrograms.tenantId, rec.tenantId)),
        db
          .select()
          .from(loyaltyEnrollments)
          .where(
            and(
              eq(loyaltyEnrollments.tenantId, rec.tenantId),
              eq(loyaltyEnrollments.clientId, rec.id),
            ),
          ),
        db
          .execute(
            sql`SELECT public.loyalty_available_balance(${rec.tenantId}::uuid,${rec.id}::uuid) AS total`,
          )
          .then((r) => r.rows),
        db
          .select({
            id: loyaltyTransactions.id,
            pointsDelta: loyaltyTransactions.pointsDelta,
            reason: loyaltyTransactions.reason,
            createdAt: loyaltyTransactions.createdAt,
          })
          .from(loyaltyTransactions)
          .where(filter)
          .orderBy(desc(loyaltyTransactions.createdAt))
          .limit(20),
        db
          .select({
            id: loyaltyRewards.id,
            name: loyaltyRewards.name,
            pointsRequired: loyaltyRewards.pointsRequired,
            discountPercent: loyaltyRewards.discountPercent,
            minTier: loyaltyRewards.minTier,
          })
          .from(loyaltyRewards)
          .where(and(eq(loyaltyRewards.tenantId, rec.tenantId), eq(loyaltyRewards.isActive, true)))
          .orderBy(loyaltyRewards.pointsRequired)
          .limit(30),
        db.execute(
          sql`SELECT campaign_opt_in AS "campaignOptIn",birth_month AS "birthMonth",birth_day AS "birthDay" FROM public.loyalty_enrollments WHERE tenant_id=${rec.tenantId}::uuid AND client_id=${rec.id}::uuid`,
        ),
        db.execute(
          sql`SELECT id,kind,points,created_at AS "createdAt" FROM public.loyalty_automation_events WHERE tenant_id=${rec.tenantId}::uuid AND client_id=${rec.id}::uuid AND kind<>'EXPIRY' AND created_at>=now()-interval '30 days' ORDER BY created_at DESC LIMIT 20`,
        ),
        db.execute(
          sql`SELECT d.days,COALESCE((SELECT sum(remaining) FROM public.loyalty_point_lots WHERE tenant_id=${rec.tenantId}::uuid AND client_id=${rec.id}::uuid AND expires_at>now() AND expires_at<=now()+make_interval(days=>d.days)),0) AS total FROM (SELECT COALESCE((SELECT expiry_notice_days FROM public.loyalty_automation_settings WHERE tenant_id=${rec.tenantId}::uuid),7) AS days) d`,
        ),
      ]);
      return {
        tenantId: rec.tenantId,
        clientId: rec.id,
        shopName: shop.name,
        currency: shop.currency,
        program: program
          ? {
              isActive: program.isActive,
              mode: program.mode,
              points: program.points,
              spendStepCents: program.spendStepCents,
              silverPoints: program.silverPoints,
              goldPoints: program.goldPoints,
              vipPoints: program.vipPoints,
              expiryDays: program.expiryDays,
            }
          : null,
        enrolled: !!membership,
        balance: Number(balance.total),
        preferences: (preferences.rows[0] ?? null) as LoyaltyWallet["preferences"],
        notices: notices.rows.map((n) => ({
          id: String(n.id),
          kind: String(n.kind),
          points: Number(n.points),
          createdAt: new Date(String(n.createdAt)).toISOString(),
        })),
        expiringPoints: Number(expiring.rows[0].total),
        expiryNoticeDays: Number(expiring.rows[0].days),
        tier: loyaltyTier(Number(balance.total), program),
        history: history.map((h) => ({ ...h, createdAt: h.createdAt.toISOString() })),
        rewards,
      };
    }),
  );
}
