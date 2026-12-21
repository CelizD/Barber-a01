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
      (SELECT round(coalesce(sum(CASE
          WHEN s.effective_price_cents=0 AND s.applied_voucher_id IS NULL THEN
            CASE s.billing_cycle WHEN 'ANNUAL' THEN p.price_cents*10 WHEN 'SEMIANNUAL' THEN round(p.price_cents*5.5) ELSE p.price_cents END
          ELSE s.effective_price_cents END::numeric /
          CASE s.billing_cycle WHEN 'ANNUAL' THEN 12 WHEN 'SEMIANNUAL' THEN 6 ELSE 1 END),0))
        FROM ${saasSubscriptions} s JOIN ${saasPlans} p ON p.id=s.plan_id JOIN ${tenants} t ON t.id=s.tenant_id
        WHERE s.status='ACTIVE' AND t.status='ACTIVE' AND s.current_period_end>now()
          AND p.currency=coalesce((SELECT default_currency FROM public.global_settings WHERE id='default'),'MXN')) AS "mrrCents",
      (SELECT coalesce(sum(amount_cents),0) FROM ${saasInvoices} WHERE status = 'PAID' AND currency=coalesce((SELECT default_currency FROM public.global_settings WHERE id='default'),'MXN')) AS "paidInvoicesTotalCents"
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
  const updated = await db.transaction(async (tx) => {
    const [old] = await tx
      .select({ role: users.role })
      .from(users)
      .where(eq(users.id, params.userId))
      .for("update");
    if (!old) return undefined;
    const [row] = await tx
      .update(users)
      .set({
        role: params.role ?? undefined,
        // Preserve a custom policy on same-role edits; a different employee role
        // requires the owner to authorize modules again.
        tenantPermissionsJson: params.role
          ? sql`CASE WHEN ${users.role} = ${params.role} THEN ${users.tenantPermissionsJson} WHEN ${params.role} IN ('BARBER','RECEPTIONIST') AND ${users.tenantPermissionsJson} IS NOT NULL THEN '[]'::jsonb ELSE NULL END`
          : undefined,
        isActive: params.isActive ?? undefined,
        updatedAt: new Date(),
      })
      .where(eq(users.id, params.userId))
      .returning();

    if (
      row &&
      (params.isActive === false || (params.role !== undefined && params.role !== old.role))
    )
      await revokeUserSessionsInTx(tx, row.id);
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

// Check optional schema before referencing it: PostgreSQL resolves relations
// even inside CASE branches. Unknown ownership must never become "unmanaged".
export async function isStaffBillingSchemaReady(): Promise<boolean> {
  const result = await db.execute(sql`
    SELECT
      to_regclass('public.cron_job_runs') IS NOT NULL
      AND to_regclass('public.saas_billing_accounts') IS NOT NULL
      AND to_regclass('public.saas_billing_cycles') IS NOT NULL
      AND to_regclass('public.saas_billing_receipts') IS NOT NULL
      AND to_regclass('public.saas_stripe_contracts') IS NOT NULL
      AND to_regclass('public.saas_stripe_events') IS NOT NULL
      AND to_regclass('public.saas_stripe_invoices') IS NOT NULL
      AND to_regclass('public.saas_stripe_refunds') IS NOT NULL
      AND to_regclass('public.saas_billing_notices') IS NOT NULL
      AND to_regclass('public.saas_fiscal_receivers') IS NOT NULL
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.saas_billing_accounts')
        AND tgname='exclusive_local_authority' AND tgenabled IN ('O','A'))
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.saas_stripe_contracts')
        AND tgname='exclusive_stripe_authority' AND tgenabled IN ('O','A'))
      AS ready
  `);
  return result.rows[0]?.ready === true;
}

export class StaffBillingSchemaUnavailableError extends Error {
  constructor() {
    super("Facturación SaaS en mantenimiento. Verifica las migraciones y recarga el panel.");
  }
}

async function requireStaffBillingSchema() {
  if (!(await isStaffBillingSchemaReady())) throw new StaffBillingSchemaUnavailableError();
}

export async function listBillingOverview() {
  const schemaReady = await isStaffBillingSchemaReady();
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
        billingCycle: saasSubscriptions.billingCycle,
        effectivePriceCents: sql<number>`CASE WHEN ${saasSubscriptions.effectivePriceCents}=0 AND ${saasSubscriptions.appliedVoucherId} IS NULL
          THEN CASE ${saasSubscriptions.billingCycle} WHEN 'ANNUAL' THEN ${saasPlans.priceCents}*10 WHEN 'SEMIANNUAL' THEN round(${saasPlans.priceCents}*5.5)::int ELSE ${saasPlans.priceCents} END
          ELSE ${saasSubscriptions.effectivePriceCents} END`,
        currency: saasPlans.currency,
        managed: schemaReady
          ? sql<
              boolean | null
            >`EXISTS(SELECT 1 FROM public.saas_billing_accounts a WHERE a.subscription_id=${saasSubscriptions.id}) OR EXISTS(SELECT 1 FROM public.saas_stripe_contracts c WHERE c.subscription_id=${saasSubscriptions.id})`
          : sql<boolean | null>`NULL::boolean`,
        stripeManaged: schemaReady
          ? sql<
              boolean | null
            >`EXISTS(SELECT 1 FROM public.saas_stripe_contracts b WHERE b.subscription_id=${saasSubscriptions.id})`
          : sql<boolean | null>`NULL::boolean`,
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
        managed: schemaReady
          ? sql<
              boolean | null
            >`EXISTS(SELECT 1 FROM public.saas_billing_cycles b WHERE b.invoice_id=${saasInvoices.id})`
          : sql<boolean | null>`NULL::boolean`,
        stripeManaged: schemaReady
          ? sql<
              boolean | null
            >`EXISTS(SELECT 1 FROM public.saas_stripe_invoices b WHERE b.invoice_id=${saasInvoices.id})`
          : sql<boolean | null>`NULL::boolean`,
        refundedCents: schemaReady
          ? sql<
              number | null
            >`coalesce((SELECT refunded_cents FROM public.saas_stripe_invoices b WHERE b.invoice_id=${saasInvoices.id}),0)`
          : sql<number | null>`NULL::integer`,
      })
      .from(saasInvoices)
      .innerJoin(tenants, eq(saasInvoices.tenantId, tenants.id))
      .orderBy(desc(saasInvoices.issuedAt))
      .limit(40),
  ]);

  return {
    schemaReady,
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
  await requireStaffBillingSchema();
  const [plan] = await db
    .select()
    .from(saasPlans)
    .where(eq(saasPlans.code, params.planCode))
    .limit(1);

  if (!plan) {
    throw new Error("Plan SaaS no encontrado");
  }

  const nextEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  const subscription = await db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.id, params.tenantId))
      .for("update")
      .limit(1);
    if (!target) throw new Error("Barbería no encontrada");
    const [existing] = await tx
      .select()
      .from(saasSubscriptions)
      .where(eq(saasSubscriptions.tenantId, params.tenantId))
      .limit(1);
    const changingPlan = existing && existing.planId !== plan.id;
    if (existing) {
      const stripe = await tx.execute(
        sql`SELECT 1 FROM public.saas_stripe_contracts WHERE subscription_id=${existing.id}`,
      );
      if (stripe.rows.length)
        throw new Error("La suscripción se administra mediante Stripe Billing");
      const managed = await tx.execute(
        sql`SELECT 1 FROM public.saas_billing_accounts WHERE subscription_id=${existing.id}`,
      );
      if (managed.rows.length && (params.status !== undefined || existing.status === "PAST_DUE"))
        throw new Error("Gestiona el estado mediante conciliación del ciclo");
    }
    if ((!existing || changingPlan) && !plan.signupAvailable)
      throw new Error("La versión histórica no está disponible para una nueva contratación");
    if (changingPlan && existing.appliedVoucherId)
      throw new Error(
        "La suscripción tiene un cupón aplicado. Revisa el acuerdo comercial antes de cambiar de plan.",
      );
    await tx
      .update(tenants)
      .set({ planId: plan.id, updatedAt: new Date() })
      .where(eq(tenants.id, params.tenantId));
    let subscription;
    if (existing) {
      [subscription] = await tx
        .update(saasSubscriptions)
        .set({
          planId: plan.id,
          status: params.status ?? existing.status,
          effectivePriceCents: changingPlan
            ? calculateCycleQuote(plan.priceCents, existing.billingCycle).billedTotalCents
            : undefined,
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
      tenantId: params.tenantId,
      actorUserId: params.actorAdminId,
      action: "SAAS_SUBSCRIPTION_UPDATED",
      entityType: "saas_subscription",
      entityId: subscription.id,
      metadataJson: {
        previousPlanId: existing?.planId ?? null,
        nextPlanId: plan.id,
        planCode: plan.code,
        status: subscription.status,
        previousPriceCents: existing?.effectivePriceCents ?? null,
        effectivePriceCents: subscription.effectivePriceCents,
      },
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
  await requireStaffBillingSchema();
  return db.transaction(async (tx) => {
    await tx
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.id, params.tenantId))
      .for("update");
    const [sub] = await tx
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

    const managed = await tx.execute(
      sql`SELECT 1 FROM public.saas_billing_accounts WHERE subscription_id=${sub.subId} UNION ALL SELECT 1 FROM public.saas_stripe_contracts WHERE subscription_id=${sub.subId}`,
    );
    if (managed.rows.length)
      throw new Error("La facturación automática administra esta suscripción");
    const prior = await tx
      .select()
      .from(saasInvoices)
      .where(
        sql`${saasInvoices.subscriptionId}=${sub.subId} AND ${saasInvoices.periodLabel}=${params.periodLabel}`,
      )
      .limit(1);
    if (prior[0]) return prior[0];
    const status: InvoiceStatus = params.markPaid ? "PAID" : "OPEN";
    const invoiceNumber = `VOR-${randomBytes(12).toString("hex").toUpperCase()}`;

    const [invoice] = await tx
      .insert(saasInvoices)
      .values({
        tenantId: params.tenantId,
        subscriptionId: sub.subId,
        invoiceNumber,
        amountCents:
          sub.effectivePriceCents > 0 || sub.appliedVoucherId
            ? sub.effectivePriceCents
            : calculateCycleQuote(sub.priceCents, sub.billingCycle).billedTotalCents,
        currency: sub.currency,
        status,
        periodLabel: params.periodLabel,
        paidAt: params.markPaid ? new Date() : null,
      })
      .returning();

    await tx.insert(auditLogs).values({
      tenantId: params.tenantId,
      actorUserId: params.actorAdminId,
      action: "SAAS_INVOICE_ISSUED",
      entityType: "saas_invoice",
      entityId: invoice.id,
      metadataJson: {
        invoiceNumber: invoice.invoiceNumber,
        amountCents: invoice.amountCents,
        status,
      },
    });

    return invoice;
  });
}
