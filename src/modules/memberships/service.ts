import { assertCommercialFeature, commercialFeatureEnabled } from "@/modules/billing/commercial-access";
import { and, asc, desc, eq, gt, lte } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  clientMemberships,
  clients,
  membershipPlans,
  membershipUsageLogs,
  tenants,
  type ClientMembershipStatus,
} from "@/db/schema";
import { dispatchNotification } from "@/lib/integrations/notifications";
import { recordAuditLog } from "@/lib/audit";

export class MembershipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MembershipError";
  }
}

export interface MembershipPlanItem {
  id: string;
  name: string;
  description: string | null;
  priceCents: number;
  currency: string;
  billingCycleDays: number;
  includedCredits: number | null;
  isUnlimited: boolean;
  benefitsJson: string[];
  isActive: boolean;
}

export interface ClientMembershipItem {
  id: string;
  clientId: string;
  clientName: string;
  clientPhone: string;
  planId: string;
  planName: string;
  priceCents: number;
  isUnlimited: boolean;
  includedCredits: number | null;
  status: ClientMembershipStatus;
  creditsRemaining: number | null;
  autoRenew: boolean;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  renewalsCount: number;
}

export async function getMembershipsOverview(tenantId: string) {
  const [plans, subs] = await Promise.all([
    db
      .select()
      .from(membershipPlans)
      .where(eq(membershipPlans.tenantId, tenantId))
      .orderBy(asc(membershipPlans.priceCents)),
    db
      .select({
        id: clientMemberships.id,
        clientId: clientMemberships.clientId,
        clientName: clients.fullName,
        clientPhone: clients.phone,
        planId: clientMemberships.planId,
        planName: membershipPlans.name,
        priceCents: membershipPlans.priceCents,
        isUnlimited: membershipPlans.isUnlimited,
        includedCredits: membershipPlans.includedCredits,
        status: clientMemberships.status,
        creditsRemaining: clientMemberships.creditsRemaining,
        autoRenew: clientMemberships.autoRenew,
        currentPeriodStart: clientMemberships.currentPeriodStart,
        currentPeriodEnd: clientMemberships.currentPeriodEnd,
        renewalsCount: clientMemberships.renewalsCount,
      })
      .from(clientMemberships)
      .innerJoin(clients, and(eq(clientMemberships.clientId, clients.id), eq(clientMemberships.tenantId, clients.tenantId)))
      .innerJoin(membershipPlans, and(eq(clientMemberships.planId, membershipPlans.id), eq(clientMemberships.tenantId, membershipPlans.tenantId)))
      .where(eq(clientMemberships.tenantId, tenantId))
      .orderBy(desc(clientMemberships.createdAt)),
  ]);

  const activeSubs = subs.filter((s) => s.status === "ACTIVE");
  const membershipMrrCents = activeSubs.reduce((acc, s) => acc + s.priceCents, 0);

  return {
    plans: plans as MembershipPlanItem[],
    memberships: subs.map((s) => ({
      ...s,
      currentPeriodStart: s.currentPeriodStart.toISOString(),
      currentPeriodEnd: s.currentPeriodEnd.toISOString(),
    })) as ClientMembershipItem[],
    activeMembersCount: activeSubs.length,
    membershipMrrCents,
  };
}

export async function getClientActiveMembership(tenantId: string, clientId: string) {
  const rows = await db
    .select({
      id: clientMemberships.id,
      status: clientMemberships.status,
      creditsRemaining: clientMemberships.creditsRemaining,
      autoRenew: clientMemberships.autoRenew,
      currentPeriodEnd: clientMemberships.currentPeriodEnd,
      renewalsCount: clientMemberships.renewalsCount,
      planName: membershipPlans.name,
      priceCents: membershipPlans.priceCents,
      isUnlimited: membershipPlans.isUnlimited,
      includedCredits: membershipPlans.includedCredits,
      benefitsJson: membershipPlans.benefitsJson,
    })
    .from(clientMemberships)
    .innerJoin(clients, and(eq(clientMemberships.clientId, clients.id), eq(clientMemberships.tenantId, clients.tenantId)))
    .innerJoin(membershipPlans, and(eq(clientMemberships.planId, membershipPlans.id), eq(clientMemberships.tenantId, membershipPlans.tenantId)))
    .where(
      and(
        eq(clientMemberships.tenantId, tenantId),
        eq(clientMemberships.clientId, clientId),
        eq(clientMemberships.status, "ACTIVE"),
        gt(clientMemberships.currentPeriodEnd, new Date()),
        eq(membershipPlans.isActive, true),
      ),
    )
    .orderBy(desc(clientMemberships.createdAt))
    .limit(1);

  return rows[0] ?? null;
}

export async function createMembershipPlan(params: {
  tenantId: string;
  actorUserId: string;
  name: string;
  description?: string | null;
  priceCents: number;
  currency?: string;
  billingCycleDays?: number;
  includedCredits?: number | null;
  isUnlimited: boolean;
  benefits?: string[];
}) {
  await assertCommercialFeature(params.tenantId, "memberships");
  if (!params.isUnlimited && (!params.includedCredits || params.includedCredits <= 0)) {
    throw new MembershipError("Especifica la cantidad de usos incluidos o marca el plan como ilimitado");
  }

  const [created] = await db
    .insert(membershipPlans)
    .values({
      tenantId: params.tenantId,
      name: params.name.trim(),
      description: params.description?.trim() || null,
      priceCents: params.priceCents,
      currency: params.currency ?? "MXN",
      billingCycleDays: params.billingCycleDays ?? 30,
      includedCredits: params.isUnlimited ? null : (params.includedCredits ?? 4),
      isUnlimited: params.isUnlimited,
      benefitsJson: params.benefits ?? [],
      isActive: true,
    })
    .returning();

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "MEMBERSHIP_PLAN_CREATED",
    entityType: "membership_plan",
    entityId: created.id,
    metadata: { name: created.name, priceCents: created.priceCents, isUnlimited: created.isUnlimited },
  });

  return created;
}

export async function enrollClientMembership(params: {
  tenantId: string;
  clientId: string;
  planId: string;
  autoRenew?: boolean;
  actorUserId: string;
}) {
  await assertCommercialFeature(params.tenantId, "memberships");
  const [plan] = await db
    .select()
    .from(membershipPlans)
    .where(
      and(
        eq(membershipPlans.id, params.planId),
        eq(membershipPlans.tenantId, params.tenantId),
        eq(membershipPlans.isActive, true),
      ),
    )
    .limit(1);

  if (!plan) {
    throw new MembershipError("Plan de membresía no encontrado o inactivo");
  }

  const [client] = await db
    .select()
    .from(clients)
    .where(and(eq(clients.id, params.clientId), eq(clients.tenantId, params.tenantId)))
    .limit(1);

  if (!client) {
    throw new MembershipError("Cliente no encontrado");
  }

  const now = new Date();
  const periodEnd = new Date(now.getTime() + plan.billingCycleDays * 24 * 60 * 60 * 1000);

  const [created] = await db
    .insert(clientMemberships)
    .values({
      tenantId: params.tenantId,
      clientId: client.id,
      planId: plan.id,
      status: "ACTIVE",
      creditsRemaining: plan.isUnlimited ? null : plan.includedCredits,
      autoRenew: params.autoRenew ?? true,
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      renewalsCount: 0,
    })
    .returning();

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "CLIENT_MEMBERSHIP_ENROLLED",
    entityType: "client_membership",
    entityId: created.id,
    metadata: { clientId: client.id, planId: plan.id, autoRenew: created.autoRenew },
  });

  return created;
}

export async function consumeMembershipCredit(params: {
  tenantId: string;
  membershipId: string;
  appointmentId?: string | null;
  notes?: string | null;
  actorUserId: string;
}) {
  const updated = await db.transaction(async (tx) => {
    const rows = await tx
      .select({
        membership: clientMemberships,
        plan: membershipPlans,
      })
      .from(clientMemberships)
      .innerJoin(clients, and(eq(clientMemberships.clientId, clients.id), eq(clientMemberships.tenantId, clients.tenantId)))
      .innerJoin(membershipPlans, and(eq(clientMemberships.planId, membershipPlans.id), eq(clientMemberships.tenantId, membershipPlans.tenantId)))
      .where(
        and(
          eq(clientMemberships.id, params.membershipId),
          eq(clientMemberships.tenantId, params.tenantId),
        ),
      )
      .limit(1).for("update", { of: clientMemberships });

    if (rows.length === 0) {
      throw new MembershipError("Membresía no encontrada");
    }

    const { membership, plan } = rows[0];
    if (membership.status !== "ACTIVE" || !plan.isActive || membership.currentPeriodEnd <= new Date()) {
      throw new MembershipError("La membresía no está activa");
    }

    if (params.appointmentId) {
      const [appointment] = await tx.select({ id: appointments.id }).from(appointments).where(and(
        eq(appointments.id, params.appointmentId), eq(appointments.tenantId, params.tenantId), eq(appointments.clientId, membership.clientId),
      )).limit(1);
      if (!appointment) throw new MembershipError("Cita no encontrada para esta membresía");
      const [used] = await tx.select({ id: membershipUsageLogs.id }).from(membershipUsageLogs).where(and(
        eq(membershipUsageLogs.tenantId, params.tenantId), eq(membershipUsageLogs.membershipId, membership.id),
        eq(membershipUsageLogs.appointmentId, params.appointmentId), eq(membershipUsageLogs.action, "CONSUME"),
      )).limit(1);
      if (used) throw new MembershipError("Ya se registró un uso para esta cita");
    }
    let nextCredits: number | null = null;
    let delta = 0;

    if (!plan.isUnlimited) {
      const current = membership.creditsRemaining ?? 0;
      if (current <= 0) {
        throw new MembershipError("El cliente ya agotó todos los usos de su ciclo actual");
      }
      nextCredits = current - 1;
      delta = -1;
    }

    const [saved] = await tx
      .update(clientMemberships)
      .set({
        creditsRemaining: nextCredits,
        updatedAt: new Date(),
      })
      .where(and(eq(clientMemberships.id, membership.id), eq(clientMemberships.tenantId, params.tenantId)))
      .returning();

    await tx.insert(membershipUsageLogs).values({
      tenantId: params.tenantId,
      membershipId: membership.id,
      appointmentId: params.appointmentId ?? null,
      action: "CONSUME",
      creditsDelta: delta,
      creditsAfter: nextCredits,
      notes: params.notes?.trim() || `Uso registrado (${plan.name})`,
      actorUserId: params.actorUserId,
    });

    return saved;
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "MEMBERSHIP_CREDIT_CONSUMED",
    entityType: "client_membership",
    entityId: updated.id,
    metadata: { creditsRemaining: updated.creditsRemaining },
  });

  return updated;
}

export async function updateClientMembership(params: {
  tenantId: string;
  membershipId: string;
  status?: ClientMembershipStatus;
  autoRenew?: boolean;
  actorUserId: string;
}) {
  if (params.autoRenew === true) await assertCommercialFeature(params.tenantId, "memberships");
  const [updated] = await db
    .update(clientMemberships)
    .set({
      status: params.status ?? undefined,
      autoRenew: params.autoRenew ?? undefined,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(clientMemberships.id, params.membershipId),
        eq(clientMemberships.tenantId, params.tenantId),
      ),
    )
    .returning();

  if (!updated) {
    throw new MembershipError("Membresía no encontrada");
  }

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "CLIENT_MEMBERSHIP_UPDATED",
    entityType: "client_membership",
    entityId: updated.id,
    metadata: { status: updated.status, autoRenew: updated.autoRenew },
  });

  return updated;
}

/**
 * Automatically renews all ACTIVE memberships whose billing cycle has ended and have autoRenew enabled,
 * resetting their credits and notifying the client via WhatsApp + Email.
 */
export async function processMembershipAutoRenewals(now = new Date()) {
  const due = await db
    .select({
      membership: clientMemberships,
      plan: membershipPlans,
      client: clients,
      tenant: tenants,
    })
    .from(clientMemberships)
    .innerJoin(membershipPlans, and(eq(clientMemberships.planId, membershipPlans.id), eq(clientMemberships.tenantId, membershipPlans.tenantId)))
    .innerJoin(clients, and(eq(clientMemberships.clientId, clients.id), eq(clientMemberships.tenantId, clients.tenantId)))
    .innerJoin(tenants, eq(clientMemberships.tenantId, tenants.id))
    .where(
      and(
        eq(clientMemberships.status, "ACTIVE"),
        lte(clientMemberships.currentPeriodEnd, now),
      ),
    );

  let renewedCount = 0;
  let expiredCount = 0;

  for (const row of due) {
    const unchanged = and(
      eq(clientMemberships.id, row.membership.id),
      eq(clientMemberships.tenantId, row.membership.tenantId),
      eq(clientMemberships.status, "ACTIVE"),
      eq(clientMemberships.currentPeriodEnd, row.membership.currentPeriodEnd),
      eq(clientMemberships.autoRenew, row.membership.autoRenew),
    );
    if (!row.membership.autoRenew || !row.plan.isActive) {
      const expired = await db
        .update(clientMemberships)
        .set({ status: "EXPIRED", updatedAt: now })
        .where(unchanged).returning({ id: clientMemberships.id });
      expiredCount += expired.length;
      continue;
    }

    // Downgrade: preserve current membership history and paid credits, but do not create new cycles.
    if (!(await commercialFeatureEnabled(row.membership.tenantId, "memberships"))) continue;
    const nextStart = now;
    const nextEnd = new Date(now.getTime() + row.plan.billingCycleDays * 24 * 60 * 60 * 1000);
    const resetCredits = row.plan.isUnlimited ? null : row.plan.includedCredits;

    const renewed = await db.transaction(async (tx) => {
      const changed = await tx
        .update(clientMemberships)
        .set({
          creditsRemaining: resetCredits,
          currentPeriodStart: nextStart,
          currentPeriodEnd: nextEnd,
          renewalsCount: row.membership.renewalsCount + 1,
          updatedAt: now,
        })
        .where(unchanged).returning({ id: clientMemberships.id });
      if (!changed.length) return false;

      await tx.insert(membershipUsageLogs).values({
        tenantId: row.membership.tenantId,
        membershipId: row.membership.id,
        action: "RENEW",
        creditsDelta: resetCredits ?? 0,
        creditsAfter: resetCredits,
        notes: `Renovación automática ciclo #${row.membership.renewalsCount + 1}`,
      });
      return true;
    });
    if (!renewed) continue;

    await dispatchNotification({
      tenantId: row.tenant.id,
      channel: "WHATSAPP",
      recipient: row.client.phone,
      template: "membership_renewed",
      payload: {
        tenantName: row.tenant.name,
        clientName: row.client.fullName,
        message: `Tu membresía "${row.plan.name}" en ${row.tenant.name} se renovó automáticamente. ¡Tus beneficios están listos!`,
      },
    });

    renewedCount += 1;
  }

  return { checked: due.length, renewedCount, expiredCount };
}
