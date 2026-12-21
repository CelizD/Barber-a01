import { isStaffBillingSchemaReady } from "@/modules/admin/service";
import { getCommercialUsage } from "@/modules/billing/commercial-access";
import { NextResponse } from "next/server";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  appointments,
  auditLogs,
  barbers,
  branches,
  saasInvoices,
  saasPlans,
  saasSubscriptions,
  services,
  tenants,
  users,
} from "@/db/schema";
import { hasStaffPermission, requireStaffPermission } from "@/lib/security/staff-rbac";
import { revokeAllUserSessions } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit";

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("extend_trial"), days: z.number().int().min(1).max(365) }),
  z.object({ action: z.literal("force_logout_tenant") }),
]);

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireStaffPermission("tenants:read");
  if ("error" in auth) return auth.error;

  const canReadBilling = hasStaffPermission(auth.staffRole, "billing:read");
  const canReadAudit = hasStaffPermission(auth.staffRole, "audit:read");
  const { id } = await context.params;
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, id)).limit(1);
  if (!tenant) {
    return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });
  }

  const [
    tenantUsers,
    tenantBranches,
    tenantBarbers,
    tenantServices,
    recentAppointments,
    [subscription],
    invoices,
    logs,
  ] = await Promise.all([
    db.select().from(users).where(eq(users.tenantId, id)),
    db.select().from(branches).where(eq(branches.tenantId, id)),
    db.select().from(barbers).where(eq(barbers.tenantId, id)),
    db.select().from(services).where(eq(services.tenantId, id)),
    db
      .select()
      .from(appointments)
      .where(eq(appointments.tenantId, id))
      .orderBy(desc(appointments.createdAt))
      .limit(15),
    canReadBilling
      ? db
          .select({
            id: saasSubscriptions.id,
            status: saasSubscriptions.status,
            billingCycle: saasSubscriptions.billingCycle,
            trialEndsAt: saasSubscriptions.trialEndsAt,
            effectivePriceCents: saasSubscriptions.effectivePriceCents,
            currentPeriodEnd: saasSubscriptions.currentPeriodEnd,
            planCode: saasPlans.code,
            planName: saasPlans.name,
          })
          .from(saasSubscriptions)
          .innerJoin(saasPlans, eq(saasSubscriptions.planId, saasPlans.id))
          .where(eq(saasSubscriptions.tenantId, id))
          .limit(1)
      : Promise.resolve([]),
    canReadBilling
      ? db
          .select()
          .from(saasInvoices)
          .where(eq(saasInvoices.tenantId, id))
          .orderBy(desc(saasInvoices.issuedAt))
          .limit(10)
      : Promise.resolve([]),
    canReadAudit
      ? db
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.tenantId, id))
          .orderBy(desc(auditLogs.createdAt))
          .limit(20)
      : Promise.resolve([]),
  ]);

  return NextResponse.json({
    tenant: {
      ...tenant,
      createdAt: tenant.createdAt.toISOString(),
    },
    counts: {
      users: tenantUsers.length,
      branches: tenantBranches.length,
      barbers: tenantBarbers.length,
      services: tenantServices.length,
      recentAppointments: recentAppointments.length,
    },
    owner: tenantUsers.find((u) => u.role === "OWNER")
      ? {
          id: tenantUsers.find((u) => u.role === "OWNER")!.id,
          fullName: tenantUsers.find((u) => u.role === "OWNER")!.fullName,
          email: tenantUsers.find((u) => u.role === "OWNER")!.email,
          lastLoginAt:
            tenantUsers.find((u) => u.role === "OWNER")!.lastLoginAt?.toISOString() ?? null,
        }
      : null,
    commercialUsage: canReadBilling ? await getCommercialUsage(id) : null,
    subscription: subscription
      ? {
          ...subscription,
          trialEndsAt: subscription.trialEndsAt?.toISOString() ?? null,
          currentPeriodEnd: subscription.currentPeriodEnd.toISOString(),
        }
      : null,
    invoices: invoices.map((i) => ({
      id: i.id,
      invoiceNumber: i.invoiceNumber,
      amountCents: i.amountCents,
      currency: i.currency,
      status: i.status,
      periodLabel: i.periodLabel,
      issuedAt: i.issuedAt.toISOString(),
    })),
    recentLogs: logs.map((l) => ({
      id: l.id,
      action: l.action,
      entityType: l.entityType,
      createdAt: l.createdAt.toISOString(),
    })),
  });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireStaffPermission("tenants:write");
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  const body = await request.json();
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Acción inválida" }, { status: 400 });
  }

  if (parsed.data.action === "extend_trial") {
    if (!hasStaffPermission(auth.staffRole, "billing:write"))
      return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
    if (!(await isStaffBillingSchemaReady())) return NextResponse.json({ error: "Facturación SaaS en mantenimiento." }, { status: 503 });
    const days = parsed.data.days;
    return db.transaction(async (tx) => {
      await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, id)).for("update");
      const [sub] = await tx
        .select()
        .from(saasSubscriptions)
        .where(eq(saasSubscriptions.tenantId, id))
        .limit(1);
      if (!sub) {
        return NextResponse.json({ error: "Suscripción no encontrada" }, { status: 404 });
      }
      const baseTime = Math.max(
        Date.now(),
        sub.trialEndsAt?.getTime() ?? sub.currentPeriodEnd.getTime(),
      );
      const nextEnd = new Date(baseTime + days * 24 * 60 * 60 * 1000);

      const changed = await tx
        .update(saasSubscriptions)
        .set({
          trialEndsAt: nextEnd,
          currentPeriodEnd: nextEnd,
          updatedAt: new Date(),
        })
        .where(
          sql`${saasSubscriptions.id}=${sub.id} AND NOT EXISTS(SELECT 1 FROM public.saas_billing_accounts a WHERE a.subscription_id=${sub.id}) AND NOT EXISTS(SELECT 1 FROM public.saas_stripe_contracts c WHERE c.subscription_id=${sub.id})`,
        )
        .returning({ id: saasSubscriptions.id });
      if (!changed.length)
        return NextResponse.json(
          { error: "La suscripción se encuentra bajo gestión de facturación automática" },
          { status: 409 },
        );

      await tx.insert(auditLogs).values({
        tenantId: id,
        actorUserId: auth.session.sub,
        action: "STAFF_EXTEND_TRIAL_OR_COURTESY",
        entityType: "saas_subscription",
        entityId: sub.id,
        metadataJson: { daysAdded: days, nextEnd: nextEnd.toISOString() },
      });

      return NextResponse.json({ ok: true, nextEnd: nextEnd.toISOString() });
    });
  }

  const tenantUsers = await db.select({ id: users.id }).from(users).where(eq(users.tenantId, id));
  let totalRevoked = 0;
  for (const u of tenantUsers) {
    totalRevoked += await revokeAllUserSessions(u.id);
  }

  await recordAuditLog({
    tenantId: id,
    actorUserId: auth.session.sub,
    action: "STAFF_FORCE_LOGOUT_TENANT",
    entityType: "tenant",
    entityId: id,
    metadata: { totalRevoked },
  });

  return NextResponse.json({ ok: true, totalRevoked });
}
