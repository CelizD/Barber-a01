import { redirect } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, globalSettings, tenants } from "@/db/schema";
import { getSession } from "@/lib/auth/session";
import { DashboardShell } from "@/components/dashboard/DashboardShell";
import { AdminDashboardClient } from "@/components/dashboard/AdminDashboardClient";

export const dynamic = "force-dynamic";

export default async function AdminDashboardPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "SUPER_ADMIN" || !session.twoFactorVerified) {
    redirect("/login");
  }

  const [tenantList, [settings], logs] = await Promise.all([
    db.select().from(tenants).orderBy(desc(tenants.createdAt)),
    db.select().from(globalSettings).where(eq(globalSettings.id, "default")).limit(1),
    db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(30),
  ]);

  return (
    <DashboardShell
      title="Vorantheus SaaS Control"
      roleLabel="Super Administrador (2FA)"
      userName={session.fullName}
    >
      <AdminDashboardClient
        initialTenants={tenantList.map((t) => ({
          ...t,
          createdAt: t.createdAt.toISOString(),
        }))}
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
