import { redirect } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, globalSettings, tenants } from "@/db/schema";
import { getSession } from "@/lib/auth/session";
import {
  getGlobalSaasMetrics,
  listAllUsersWithTenant,
  listBillingOverview,
} from "@/modules/admin/service";
import { DashboardShell } from "@/components/dashboard/DashboardShell";
import { AdminDashboardClient } from "@/components/dashboard/AdminDashboardClient";

export const dynamic = "force-dynamic";

export default async function AdminDashboardPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "SUPER_ADMIN" || !session.twoFactorVerified) {
    redirect("/login");
  }

  const [metrics, tenantList, userList, billing, [settings], logs] = await Promise.all([
    getGlobalSaasMetrics(),
    db.select().from(tenants).orderBy(desc(tenants.createdAt)),
    listAllUsersWithTenant(),
    listBillingOverview(),
    db.select().from(globalSettings).where(eq(globalSettings.id, "default")).limit(1),
    db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(40),
  ]);

  return (
    <DashboardShell
      title="Vorantheus SaaS Control"
      roleLabel="Super Administrador (2FA)"
      userName={session.fullName}
    >
      <AdminDashboardClient
        metrics={metrics}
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
