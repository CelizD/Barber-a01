import { randomBytes } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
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
  const [tenantRows, userRows, apptRows, salesRows, subsRows, planRows, invoiceRows] =
    await Promise.all([
      db.select({ status: tenants.status }).from(tenants),
      db.select({ id: users.id }).from(users),
      db.select({ id: appointments.id }).from(appointments),
      db.select({ totalCents: posSales.totalCents }).from(posSales).where(eq(posSales.paymentStatus,"PAID")),
      db.select().from(saasSubscriptions),
      db.select().from(saasPlans),
      db.select().from(saasInvoices),
    ]);

  const planPriceById = new Map(planRows.map((p) => [p.id, p.priceCents]));
  const mrrCents = subsRows
    .filter((s) => s.status === "ACTIVE" || s.status === "TRIALING")
    .reduce((acc, s) => acc + (planPriceById.get(s.planId) ?? 0), 0);

  const paidInvoicesTotalCents = invoiceRows
    .filter((i) => i.status === "PAID")
    .reduce((acc, i) => acc + i.amountCents, 0);

  const globalPosVolumeCents = salesRows.reduce((acc, s) => acc + s.totalCents, 0);

  return {
    activeTenantsCount: tenantRows.filter((t) => t.status === "ACTIVE").length,
    suspendedTenantsCount: tenantRows.filter((t) => t.status === "SUSPENDED").length,
    totalUsersCount: userRows.length,
    totalAppointmentsCount: apptRows.length,
    globalPosVolumeCents,
    mrrCents,
    paidInvoicesTotalCents,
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
  const [updated] = await db
    .update(users)
    .set({
      role: params.role ?? undefined,
      isActive: params.isActive ?? undefined,
      updatedAt: new Date(),
    })
    .where(eq(users.id, params.userId))
    .returning();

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
  await tx
    .update(tenants)
    .set({ planId: plan.id, updatedAt: new Date() })
    .where(eq(tenants.id, params.tenantId));

  const [existing] = await tx
    .select()
    .from(saasSubscriptions)
    .where(eq(saasSubscriptions.tenantId, params.tenantId))
    .limit(1);

  let subscription;
  if (existing) {
    [subscription] = await tx
      .update(saasSubscriptions)
      .set({
        planId: plan.id,
        status: params.status ?? existing.status,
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
        currentPeriodEnd: nextEnd,
      })
      .returning();
  }

    return subscription;
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorAdminId,
    action: "SAAS_SUBSCRIPTION_UPDATED",
    entityType: "saas_subscription",
    entityId: subscription.id,
    metadata: { planCode: plan.code, status: subscription.status },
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
      amountCents: sub.priceCents,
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
