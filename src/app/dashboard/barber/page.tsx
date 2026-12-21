import { redirect } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { appointments, barbers, clients, services, tenants } from "@/db/schema";
import { getSession } from "@/lib/auth/session";
import { resolveActiveBarberId } from "@/lib/auth/barber-scope";
import { getBarberRankings } from "@/modules/reviews/service";
import { DashboardShell } from "@/components/dashboard/DashboardShell";
import { BarberDashboardClient } from "@/components/dashboard/BarberDashboardClient";

export const dynamic = "force-dynamic";

export default async function BarberDashboardPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "BARBER" || !session.tenantId) redirect("/dashboard");

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, session.tenantId))
    .limit(1);

  const barberId = await resolveActiveBarberId(session);
  if (!barberId) redirect("/login");

  const [barber] = await db
    .select()
    .from(barbers)
    .where(and(eq(barbers.id, barberId), eq(barbers.tenantId, session.tenantId), eq(barbers.userId, session.sub), eq(barbers.isActive, true)))
    .limit(1);

  if (!tenant || !barber) redirect("/login");

  const [apptRows, rankings] = await Promise.all([
    db
      .select({
        id: appointments.id,
        startsAt: appointments.startsAt,
        status: appointments.status,
        priceCents: appointments.priceCents,
        tipCents: appointments.tipCents,
        clientName: clients.fullName,
        clientPhone: clients.phone,
        serviceName: services.name,
      })
      .from(appointments)
      .innerJoin(clients, and(eq(appointments.clientId, clients.id), eq(appointments.tenantId, clients.tenantId)))
      .innerJoin(services, and(eq(appointments.serviceId, services.id), eq(appointments.tenantId, services.tenantId)))
      .where(and(eq(appointments.barberId, barber.id), eq(appointments.tenantId, tenant.id)))
      .orderBy(desc(appointments.startsAt))
      .limit(40),
    getBarberRankings({ tenantId: tenant.id, period: "all", sortBy: "rating" }),
  ]);

  const idx = rankings.findIndex((r) => r.barberId === barber.id);
  const myRanking = idx >= 0 ? rankings[idx] : null;

  return (
    <DashboardShell
      title={tenant.name}
      roleLabel="Barbero"
      userName={barber.displayName}
      publicSlug={tenant.slug}
    >
      <BarberDashboardClient
        barber={barber}
        currency={tenant.currency}
        locale={tenant.locale}
        initialAppointments={apptRows.map((a) => ({
          ...a,
          startsAt: a.startsAt.toISOString(),
        }))}
        ranking={myRanking}
        rankPosition={idx >= 0 ? idx + 1 : 0}
      />
    </DashboardShell>
  );
}
