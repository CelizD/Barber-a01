import { FinancialReconciliationReport } from "@/components/dashboard/FinancialReconciliationReport";
import { redirect } from "next/navigation";
import { desc, eq, inArray, count } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, globalSettings, tenants, paymentReviewCases } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { STAFF_ROLE_PERMISSIONS } from "@/lib/security/staff-permissions";
import {
  getGlobalSaasMetrics,
  listAllUsersWithTenant,
  listBillingOverview,
} from "@/modules/admin/service";
import { DashboardShell } from "@/components/dashboard/DashboardShell";
import { StaffFinancialAlertsPanel } from "@/components/dashboard/StaffFinancialAlertsPanel";
import { AdminDashboardClient } from "@/components/dashboard/AdminDashboardClient";

export const dynamic = "force-dynamic";

export default async function AdminDashboardPage() {
  const auth = await requireStaffPermission("overview:read");
  if ("error" in auth) {
    if (auth.error.status === 401) redirect("/login");
    return (
      <DashboardShell title="Acceso Staff restringido" roleLabel="Staff" userName="Operador">
        <p role="alert">Tu cuenta no tiene un rol Staff autorizado. Contacta al administrador.</p>
      </DashboardShell>
    );
  }
  const { session, staffRole } = auth;
  const permissions = STAFF_ROLE_PERMISSIONS[staffRole];
  const canReadBilling = permissions.includes("billing:read");

  const [metrics, tenantList, userList, billing, [settings], logs] = await Promise.all([
    getGlobalSaasMetrics(),
    db.select().from(tenants).orderBy(desc(tenants.createdAt)),
    permissions.includes("users:read") ? listAllUsersWithTenant() : Promise.resolve([]),
    canReadBilling
      ? listBillingOverview()
      : Promise.resolve({ schemaReady: false, plans: [], subscriptions: [], invoices: [] }),
    db.select().from(globalSettings).where(eq(globalSettings.id, "default")).limit(1),
    permissions.includes("audit:read")
      ? db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(40)
      : Promise.resolve([]),
  ]);

  const paymentAlerts = canReadBilling
    ? await db
        .select({ tenantId: paymentReviewCases.tenantId, name: tenants.name, open: count() })
        .from(paymentReviewCases)
        .innerJoin(tenants, eq(tenants.id, paymentReviewCases.tenantId))
        .where(inArray(paymentReviewCases.status, ["REVIEW_REQUIRED", "REFUND_REQUESTED"]))
        .groupBy(paymentReviewCases.tenantId, tenants.name)
        .orderBy(desc(count()))
        .limit(50)
    : [];

  return (
    <DashboardShell
      title="Vorantheus SaaS Control"
      roleLabel={`Staff · ${staffRole} (2FA)`}
      userName={session.fullName}
    >
      {canReadBilling && (
        <section className="surface-card rounded-xl p-4 mb-4" aria-label="Alertas financieras">
          <h2 className="font-semibold">Alertas de pagos y conciliación</h2>
          {paymentAlerts.length ? (
            <ul className="divide-y divide-white/10">
              {paymentAlerts.map((a) => (
                <li key={a.tenantId} className="flex justify-between py-2 text-sm">
                  <span>{a.name}</span>
                  <span className="text-amber-300">{a.open} expedientes abiertos</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[#a19d94]">Sin expedientes abiertos.</p>
          )}
        </section>
      )}
      {canReadBilling && (
        <>
          <StaffFinancialAlertsPanel canResolve={permissions.includes("billing:write")} />
          <FinancialReconciliationReport staff />
        </>
      )}
      <AdminDashboardClient
        staffPermissions={permissions}
        billingSchemaReady={billing.schemaReady}
        metrics={
          canReadBilling
            ? metrics
            : { ...metrics, mrrCents: 0, paidInvoicesTotalCents: 0, globalPosVolumeCents: 0 }
        }
        initialTenants={tenantList.map((t) => ({
          ...t,
          createdAt: t.createdAt.toISOString(),
        }))}
        initialUsers={userList.map((u) => ({
          id: u.id,
          email: u.email,
          fullName: u.fullName,
          role: u.role,
          isActive: u.isActive,
          tenantName: u.tenantName,
        }))}
        initialPlans={billing.plans}
        initialSubscriptions={billing.subscriptions}
        initialInvoices={billing.invoices}
        initialGlobalSettings={
          settings ?? {
            defaultCurrency: "MXN",
            defaultLocale: "es-MX",
            defaultTimezone: "America/Mexico_City",
          }
        }
        initialAuditLogs={logs.map((l) => ({
          id: l.id,
          action: l.action,
          entityType: l.entityType,
          entityId: l.entityId,
          createdAt: l.createdAt.toISOString(),
        }))}
      />
    </DashboardShell>
  );
}
