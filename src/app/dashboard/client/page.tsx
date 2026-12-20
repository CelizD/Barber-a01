import Link from "next/link";
import { redirect } from "next/navigation";
import { and, desc, eq, or } from "drizzle-orm";
import { Calendar, Crown, Gift, Plus, Star } from "lucide-react";
import { db } from "@/db";
import {
  appointments,
  barbers,
  clients,
  loyaltyTransactions,
  reviews,
  services,
  tenants,
} from "@/db/schema";
import { getSession } from "@/lib/auth/session";
import { formatCurrency } from "@/lib/format";
import { getClientActiveMembership } from "@/modules/memberships/service";
import { DashboardShell } from "@/components/dashboard/DashboardShell";

export const dynamic = "force-dynamic";

export default async function ClientDashboardPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "CLIENT" || !session.tenantId) redirect("/dashboard");

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, session.tenantId))
    .limit(1);

  if (!tenant) redirect("/login");

  const [clientRecord] = await db
    .select()
    .from(clients)
    .where(
      and(
        eq(clients.tenantId, tenant.id),
        or(eq(clients.userId, session.sub), eq(clients.email, session.email)),
      ),
    )
    .limit(1);

  const clientAppointments = clientRecord
    ? await db
        .select({
          id: appointments.id,
          startsAt: appointments.startsAt,
          status: appointments.status,
          priceCents: appointments.priceCents,
          manageToken: appointments.manageToken,
          reviewToken: appointments.reviewToken,
          barberName: barbers.displayName,
          serviceName: services.name,
        })
        .from(appointments)
        .innerJoin(barbers, eq(appointments.barberId, barbers.id))
        .innerJoin(services, eq(appointments.serviceId, services.id))
        .where(
          and(
            eq(appointments.tenantId, tenant.id),
            eq(appointments.clientId, clientRecord.id),
          ),
        )
        .orderBy(desc(appointments.startsAt))
        .limit(40)
    : [];

  const [clientReviews, loyaltyTxs, activeMembership] = clientRecord
    ? await Promise.all([
        db
          .select({
            appointmentId: reviews.appointmentId,
            rating: reviews.rating,
          })
          .from(reviews)
          .where(eq(reviews.clientId, clientRecord.id)),
        db
          .select({ pointsDelta: loyaltyTransactions.pointsDelta })
          .from(loyaltyTransactions)
          .where(
            and(
              eq(loyaltyTransactions.tenantId, tenant.id),
              eq(loyaltyTransactions.clientId, clientRecord.id),
            ),
          ),
        getClientActiveMembership(tenant.id, clientRecord.id),
      ])
    : [[], [], null];

  const ratingByAppointment = new Map(clientReviews.map((r) => [r.appointmentId, r.rating]));
  const pointsBalance = Math.max(
    0,
    loyaltyTxs.reduce((acc, t) => acc + t.pointsDelta, 0),
  );

  const upcoming = clientAppointments.filter(
    (a) => a.status === "CONFIRMED" || a.status === "PENDING" || a.status === "IN_PROGRESS",
  );
  const history = clientAppointments.filter(
    (a) => a.status === "COMPLETED" || a.status === "CANCELLED" || a.status === "NO_SHOW",
  );

  return (
    <DashboardShell
      title={tenant.name}
      roleLabel="Cliente"
      userName={session.fullName}
      publicSlug={tenant.slug}
    >
      <div className="space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-serif text-3xl font-semibold">Mi Perfil y Citas</h1>
            <p className="text-xs text-[#a19d94] mt-1">
              Gestiona tus reservas, consulta tus puntos acumulados y califica a tu barbero.
            </p>
          </div>
          <Link
            href={`/b/${tenant.slug}`}
            className="btn-gold px-5 py-2.5 rounded-md text-sm flex items-center gap-2"
          >
            <Plus className="h-4 w-4" />
            Reservar nueva cita
          </Link>
        </div>

        {/* Summary KPIs */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="surface-card rounded-lg p-5">
            <p className="text-xs text-[#a19d94]">Próximas citas</p>
            <p className="font-serif text-3xl font-semibold mt-1">{upcoming.length}</p>
          </div>
          <div className="surface-card rounded-lg p-5">
            <p className="text-xs text-[#a19d94]">Visitas completadas</p>
            <p className="font-serif text-3xl font-semibold mt-1">
              {clientRecord?.visitsCount ?? 0}
              {clientRecord?.isFrequent && (
                <span className="ml-2 text-xs font-sans px-2 py-0.5 rounded bg-[#c9a45c]/15 text-[#dfbe7a] border border-[#c9a45c]/30">
                  Cliente Frecuente
                </span>
              )}
            </p>
          </div>
          <div className="surface-card rounded-lg p-5">
            <p className="text-xs text-[#a19d94] flex items-center gap-1.5">
              <Gift className="h-3.5 w-3.5 text-[#c9a45c]" />
              Puntos Vorantheus Club
            </p>
            <p className="font-serif text-3xl font-semibold text-[#c9a45c] mt-1">
              {pointsBalance} pts
            </p>
          </div>
        </div>

        {activeMembership && (
          <section className="rounded-xl border border-[#c9a45c]/35 bg-[#c9a45c]/10 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-xs uppercase tracking-[0.18em] text-[#c9a45c] font-semibold flex items-center gap-1.5">
                <Crown className="h-4 w-4" />
                Membresía Club VIP Activa
              </p>
              <h2 className="font-serif text-2xl font-semibold text-[#f4f1ea] mt-1">
                {activeMembership.planName}
              </h2>
              <p className="text-xs text-[#dfbe7a] mt-1">
                {activeMembership.isUnlimited
                  ? "Usos ilimitados incluidos este mes"
                  : `${activeMembership.creditsRemaining ?? 0} de ${activeMembership.includedCredits ?? 0} usos restantes`}{" "}
                · Próxima renovación:{" "}
                {activeMembership.currentPeriodEnd.toLocaleDateString(tenant.locale)} (
                {activeMembership.autoRenew ? "Auto-renovación activa" : "Sin renovación automática"})
              </p>
            </div>
            <div className="text-right shrink-0">
              <span className="font-serif text-2xl font-semibold text-[#c9a45c]">
                {formatCurrency(activeMembership.priceCents, tenant.currency, tenant.locale)}
              </span>
              <span className="block text-[11px] text-[#a19d94]">mensual</span>
            </div>
          </section>
        )}

        {/* Upcoming Appointments */}
        <section className="surface-card rounded-xl p-6 space-y-4">
          <h2 className="font-serif text-2xl font-semibold flex items-center gap-2">
            <Calendar className="h-5 w-5 text-[#c9a45c]" />
            Próximas Citas
          </h2>
          {upcoming.length === 0 ? (
            <p className="text-sm text-[#a19d94]">No tienes citas próximas agendadas.</p>
          ) : (
            <div className="space-y-3">
              {upcoming.map((appt) => (
                <div
                  key={appt.id}
                  className="rounded-lg border border-white/[0.08] bg-[#0d0d11] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div>
                    <p className="font-medium text-[#f4f1ea]">
                      {appt.serviceName} · <span className="text-[#c9a45c]">{appt.barberName}</span>
                    </p>
                    <p className="text-xs text-[#a19d94] mt-0.5">
                      {appt.startsAt.toLocaleString(tenant.locale)} ·{" "}
                      {formatCurrency(appt.priceCents, tenant.currency, tenant.locale)}
                    </p>
                  </div>
                  <Link
                    href={`/b/${tenant.slug}/booking/${appt.manageToken}`}
                    className="btn-ghost px-3.5 py-2 rounded-md text-xs font-medium"
                  >
                    Reprogramar / Cancelar
                  </Link>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* History & Reviews */}
        <section className="surface-card rounded-xl p-6 space-y-4">
          <h2 className="font-serif text-2xl font-semibold">Historial y Calificaciones</h2>
          {history.length === 0 ? (
            <p className="text-sm text-[#a19d94]">Aún no tienes citas en tu historial.</p>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {history.map((appt) => {
                const rated = ratingByAppointment.get(appt.id);
                return (
                  <div
                    key={appt.id}
                    className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div>
                      <p className="text-sm font-medium text-[#f4f1ea]">
                        {appt.serviceName} con {appt.barberName}
                      </p>
                      <p className="text-xs text-[#a19d94] mt-0.5">
                        {appt.startsAt.toLocaleString(tenant.locale)} · {appt.status}
                      </p>
                    </div>
                    <div>
                      {rated ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#dfbe7a]">
                          <Star className="h-3.5 w-3.5 fill-[#c9a45c] text-[#c9a45c]" />
                          Calificada ({rated}/5)
                        </span>
                      ) : appt.status === "COMPLETED" ? (
                        <Link
                          href={`/b/${tenant.slug}/review/${appt.reviewToken}`}
                          className="btn-gold px-3.5 py-1.5 rounded-md text-xs"
                        >
                          Calificar cita
                        </Link>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </DashboardShell>
  );
}
