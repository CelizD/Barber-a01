import { calculateCycleQuote } from "@/modules/billing/pricing";
import { randomBytes } from "node:crypto";
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  auditLogs,
  posSales,
  saasInvoices,
  saasPlans,
  saasSubscriptions,
  tenants,
  users,
  type InvoiceStatus,
  type SubscriptionStatus,
  type UserRole,
} from "@/db/schema";
import { revokeUserSessionsInTx } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit";

export interface GlobalSaasMetrics {
  activeTenantsCount: number;
  suspendedTenantsCount: number;
  totalUsersCount: number;
  totalAppointmentsCount: number;
  globalPosVolumeCents: number;
  mrrCents: number;
  paidInvoicesTotalCents: number;
}

export async function getGlobalSaasMetrics(): Promise<GlobalSaasMetrics> {
  // Aggregate inside PostgreSQL rather than transferring historical tables to Node.
  // A single statement also gives all counters the same MVCC snapshot.
  const result = await db.execute(sql`
    SELECT
      (SELECT count(*) FROM ${tenants} WHERE status = 'ACTIVE') AS "activeTenantsCount",
      (SELECT count(*) FROM ${tenants} WHERE status = 'SUSPENDED') AS "suspendedTenantsCount",
      (SELECT count(*) FROM ${users}) AS "totalUsersCount",
      (SELECT count(*) FROM ${appointments}) AS "totalAppointmentsCount",
      (SELECT coalesce(sum(total_cents),0) FROM ${posSales} WHERE payment_status = 'PAID') AS "globalPosVolumeCents",
      (SELECT coalesce(sum(p.price_cents),0) FROM ${saasSubscriptions} s
        JOIN ${saasPlans} p ON p.id = s.plan_id WHERE s.status IN ('ACTIVE','TRIALING')) AS "mrrCents",
      (SELECT coalesce(sum(amount_cents),0) FROM ${saasInvoices} WHERE status = 'PAID') AS "paidInvoicesTotalCents"
  `);
  const row = result.rows[0];
  return {
    activeTenantsCount: Number(row.activeTenantsCount),
    suspendedTenantsCount: Number(row.suspendedTenantsCount),
    totalUsersCount: Number(row.totalUsersCount),
    totalAppointmentsCount: Number(row.totalAppointmentsCount),
    globalPosVolumeCents: Number(row.globalPosVolumeCents),
    mrrCents: Number(row.mrrCents),
    paidInvoicesTotalCents: Number(row.paidInvoicesTotalCents),
  };
}

export async function listAllUsersWithTenant() {
  return db
    .select({
      id: users.id,
      email: users.email,
      fullName: users.fullName,
      role: users.role,
      isActive: users.isActive,
      totpEnabled: users.totpEnabled,
      tenantId: users.tenantId,
      tenantName: tenants.name,
      tenantSlug: tenants.slug,
      createdAt: users.createdAt,
    })
    .from(users)
    .leftJoin(tenants, eq(users.tenantId, tenants.id))
    .orderBy(desc(users.createdAt))
    .limit(100);
}

export async function updateUserByAdmin(params: {
  userId: string;
  role?: UserRole;
  isActive?: boolean;
  actorAdminId: string;
}) {
  const updated = await db.transaction(async tx => {
    const [old] = await tx.select({ role: users.role }).from(users).where(eq(users.id, params.userId)).for("update");
    if (!old) return undefined;
    const [row] = await tx
    .update(users)
    .set({
      role: params.role ?? undefined,
      // Preserve a custom policy on same-role edits; a different employee role
      // requires the owner to authorize modules again.
      tenantPermissionsJson: params.role ? sql`CASE WHEN ${users.role} = ${params.role} THEN ${users.tenantPermissionsJson} WHEN ${params.role} IN ('BARBER','RECEPTIONIST') AND ${users.tenantPermissionsJson} IS NOT NULL THEN '[]'::jsonb ELSE NULL END` : undefined,
      isActive: params.isActive ?? undefined,
      updatedAt: new Date(),
    })
    .where(eq(users.id, params.userId))
    .returning();

    if (row && (params.isActive === false || (params.role !== undefined && params.role !== old.role))) await revokeUserSessionsInTx(tx, row.id);
    return row;
  });

  if (!updated) {
    throw new Error("Usuario no encontrado");
  }

  await recordAuditLog({
    tenantId: updated.tenantId,
    actorUserId: params.actorAdminId,
    action: "ADMIN_USER_UPDATED",
    entityType: "user",
    entityId: updated.id,
    metadata: { role: updated.role, isActive: updated.isActive },
  });

  return updated;
}

export async function listBillingOverview() {
  const [plans, subs, invoices] = await Promise.all([
    db.select().from(saasPlans),
    db
      .select({
        id: saasSubscriptions.id,
        tenantId: saasSubscriptions.tenantId,
        tenantName: tenants.name,
        tenantSlug: tenants.slug,
        planId: saasSubscriptions.planId,
        planCode: saasPlans.code,
        planName: saasPlans.name,
        priceCents: saasPlans.priceCents,
        maxBranches: saasPlans.maxBranches,
        status: saasSubscriptions.status,
        currentPeriodEnd: saasSubscriptions.currentPeriodEnd,
      })
      .from(saasSubscriptions)
      .innerJoin(tenants, eq(saasSubscriptions.tenantId, tenants.id))
      .innerJoin(saasPlans, eq(saasSubscriptions.planId, saasPlans.id)),
    db
      .select({
        id: saasInvoices.id,
        invoiceNumber: saasInvoices.invoiceNumber,
        tenantName: tenants.name,
        amountCents: saasInvoices.amountCents,
        currency: saasInvoices.currency,
        status: saasInvoices.status,
        periodLabel: saasInvoices.periodLabel,
        issuedAt: saasInvoices.issuedAt,
        paidAt: saasInvoices.paidAt,
      })
      .from(saasInvoices)
      .innerJoin(tenants, eq(saasInvoices.tenantId, tenants.id))
      .orderBy(desc(saasInvoices.issuedAt))
      .limit(40),
  ]);

  return {
    plans,
    subscriptions: subs.map((s) => ({
      ...s,
      currentPeriodEnd: s.currentPeriodEnd.toISOString(),
    })),
    invoices: invoices.map((i) => ({
      ...i,
      issuedAt: i.issuedAt.toISOString(),
      paidAt: i.paidAt ? i.paidAt.toISOString() : null,
    })),
  };
}

export async function updateTenantSubscription(params: {
  tenantId: string;
  planCode: string;
  status?: SubscriptionStatus;
  actorAdminId: string;
}) {
  const [plan] = await db
    .select()
    .from(saasPlans)
    .where(eq(saasPlans.code, params.planCode))
    .limit(1);

  if (!plan) {
    throw new Error("Plan SaaS no encontrado");
  }

  const nextEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  const subscription = await db.transaction(async tx => {
    const [target] = await tx.select({ id: tenants.id }).from(tenants)
      .where(eq(tenants.id, params.tenantId)).for("update").limit(1);
    if (!target) throw new Error("Barbería no encontrada");
  const [existing] = await tx
    .select()
    .from(saasSubscriptions)
    .where(eq(saasSubscriptions.tenantId, params.tenantId))
    .limit(1);
  const changingPlan = existing && existing.planId !== plan.id;
  if ((!existing || changingPlan) && !plan.signupAvailable) throw new Error("La versión histórica no está disponible para una nueva contratación");
  if (changingPlan && existing.appliedVoucherId) throw new Error("La suscripción tiene un cupón aplicado. Revisa el acuerdo comercial antes de cambiar de plan.");
  await tx.update(tenants).set({ planId: plan.id, updatedAt: new Date() }).where(eq(tenants.id, params.tenantId));
  let subscription;
  if (existing) {
    [subscription] = await tx
      .update(saasSubscriptions)
      .set({
        planId: plan.id,
        status: params.status ?? existing.status,
        effectivePriceCents: changingPlan ? calculateCycleQuote(plan.priceCents, existing.billingCycle).billedTotalCents : undefined,
        updatedAt: new Date(),
      })
      .where(eq(saasSubscriptions.id, existing.id))
      .returning();
  } else {
    [subscription] = await tx
      .insert(saasSubscriptions)
      .values({
        tenantId: params.tenantId,
        planId: plan.id,
        status: params.status ?? "ACTIVE",
        effectivePriceCents: plan.priceCents,
        currentPeriodEnd: nextEnd,
      })
      .returning();
  }

    await tx.insert(auditLogs).values({
      tenantId: params.tenantId, actorUserId: params.actorAdminId,
      action: "SAAS_SUBSCRIPTION_UPDATED", entityType: "saas_subscription", entityId: subscription.id,
      metadataJson: { previousPlanId: existing?.planId ?? null, nextPlanId: plan.id, planCode: plan.code,
        status: subscription.status, previousPriceCents: existing?.effectivePriceCents ?? null, effectivePriceCents: subscription.effectivePriceCents },
    });
    return subscription;
  });

  return subscription;
}

export async function issueTenantInvoice(params: {
  tenantId: string;
  periodLabel: string;
  actorAdminId: string;
  markPaid?: boolean;
}) {
  const [sub] = await db
    .select({
      subId: saasSubscriptions.id,
      effectivePriceCents: saasSubscriptions.effectivePriceCents,
      billingCycle: saasSubscriptions.billingCycle,
      appliedVoucherId: saasSubscriptions.appliedVoucherId,
      priceCents: saasPlans.priceCents,
      currency: saasPlans.currency,
    })
    .from(saasSubscriptions)
    .innerJoin(saasPlans, eq(saasSubscriptions.planId, saasPlans.id))
    .where(eq(saasSubscriptions.tenantId, params.tenantId))
    .limit(1);

  if (!sub) {
    throw new Error("Suscripción no encontrada para el tenant");
  }

  const status: InvoiceStatus = params.markPaid ? "PAID" : "OPEN";
  const invoiceNumber = `VOR-${params.periodLabel}-${randomBytes(3).toString("hex").toUpperCase()}`;

  const [invoice] = await db
    .insert(saasInvoices)
    .values({
      tenantId: params.tenantId,
      subscriptionId: sub.subId,
      invoiceNumber,
      amountCents: sub.effectivePriceCents > 0 || sub.appliedVoucherId ? sub.effectivePriceCents : calculateCycleQuote(sub.priceCents, sub.billingCycle).billedTotalCents,
      currency: sub.currency,
      status,
      periodLabel: params.periodLabel,
      paidAt: params.markPaid ? new Date() : null,
    })
    .returning();

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorAdminId,
    action: "SAAS_INVOICE_ISSUED",
    entityType: "saas_invoice",
    entityId: invoice.id,
    metadata: { invoiceNumber: invoice.invoiceNumber, amountCents: invoice.amountCents, status },
  });

  return invoice;
}
