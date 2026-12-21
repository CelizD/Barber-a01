import { notFound } from "next/navigation";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Clock, MapPin, Phone, Star } from "lucide-react";
import { db } from "@/db";
import { appointments, barbers, clients, reviews, services, tenants, users } from "@/db/schema";
import { listPublicInventory } from "@/modules/inventory/service";
import { formatCurrency } from "@/lib/format";
import { listApprovedClientRecords } from "@/modules/client-portal/identity";
import { getSession } from "@/lib/auth/session";
import { formatAppointmentFolio } from "@/lib/booking/folio";
import { listFollowedTenantIds } from "@/modules/client-portal/service";
import { getBarberRankings } from "@/modules/reviews/service";
import { listTenantPortfolio } from "@/modules/portfolio/service";
import { formatOpeningHoursSummary, getTenantOpeningHours } from "@/modules/schedules/service";
import { PublicBookingFlow } from "@/components/booking/PublicBookingFlow";
import { PublicStorefrontHeader } from "@/components/booking/PublicStorefrontHeader";
import { BarbershopReviewModule } from "@/components/booking/BarbershopReviewModule";
import { FollowShopButton } from "@/components/booking/FollowShopButton";

export const dynamic = "force-dynamic";

export default async function PublicBarbershopPage(props: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await props.params;

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(and(eq(tenants.slug, slug), eq(tenants.status, "ACTIVE")))
    .limit(1);

  if (!tenant) {
    notFound();
  }

  const [activeServices, activeBarbers, rankings, portfolioItems, openingHours, session, publicProducts] =
    await Promise.all([
      db
        .select()
        .from(services)
        .where(and(eq(services.tenantId, tenant.id), eq(services.isActive, true))),
      db
        .select()
        .from(barbers)
        .where(and(eq(barbers.tenantId, tenant.id), eq(barbers.isActive, true))),
      getBarberRankings({ tenantId: tenant.id, period: "all", sortBy: "rating" }),
      listTenantPortfolio({ tenantId: tenant.id, onlyActiveBarbers: true }),
      getTenantOpeningHours(tenant.id),
      getSession(),
      listPublicInventory(tenant.id),
    ]);

  const isClientSignedIn = session?.role === "CLIENT";
  let isFollowing = false;
  let clientContact: { name: string; phone: string; email: string } | undefined;
  let myCompletedBookings: {
    folio: string;
    barberName: string;
    serviceName: string;
    startsAt: string;
  }[] = [];

  if (isClientSignedIn && session) {
    const [followedIds, approved, [profile]] = await Promise.all([
      listFollowedTenantIds(session.sub).catch(() => [] as string[]),
      listApprovedClientRecords(session).catch(() => []),
      db.select({ name: users.fullName, email: users.email, phone: users.phone })
        .from(users).where(eq(users.id, session.sub)).limit(1),
    ]);
    const approvedIds = approved.map(row => row.id);
    const approvedPhone = approvedIds.length > 0
      ? await db.select({ phone: clients.phone }).from(clients)
          .where(and(inArray(clients.id, approvedIds), eq(clients.userId, session.sub)))
          .orderBy(desc(clients.updatedAt)).limit(1)
      : [];
    clientContact = {
      name: profile?.name ?? session.fullName,
      email: profile?.email ?? session.email,
      phone: profile?.phone || approvedPhone[0]?.phone || "",
    };
    const clientRow = approved.find(row => row.tenantId === tenant.id);
    isFollowing = followedIds.includes(tenant.id);

    if (clientRow) {
      const [completedAppts, existingReviews] = await Promise.all([
        db
          .select({
            id: appointments.id,
            manageToken: appointments.manageToken,
            startsAt: appointments.startsAt,
            barberName: barbers.displayName,
            serviceName: services.name,
          })
          .from(appointments)
          .innerJoin(barbers, eq(appointments.barberId, barbers.id))
          .innerJoin(services, eq(appointments.serviceId, services.id))
          .where(
            and(
              eq(appointments.tenantId, tenant.id),
              eq(appointments.clientId, clientRow.id),
              eq(appointments.status, "COMPLETED"),
            ),
          )
          .orderBy(desc(appointments.startsAt))
          .limit(5),
        db
          .select({ appointmentId: reviews.appointmentId })
          .from(reviews)
          .where(and(eq(reviews.tenantId, tenant.id), eq(reviews.clientId, clientRow.id))),
      ]);
      const reviewedIds = new Set(existingReviews.map((r) => r.appointmentId));
      myCompletedBookings = completedAppts
        .filter((a) => !reviewedIds.has(a.id))
        .map((a) => ({
          folio: formatAppointmentFolio(a.manageToken),
          barberName: a.barberName,
          serviceName: a.serviceName,
          startsAt: a.startsAt.toISOString(),
        }));
    }
  }

  const openingHoursSummary = formatOpeningHoursSummary(openingHours);
  const rankingByBarber = new Map(rankings.map((r) => [r.barberId, r]));

  const barbersWithRating = activeBarbers.map((b) => {
    const rank = rankingByBarber.get(b.id);
    return {
      id: b.id,
      displayName: b.displayName,
      specialty: b.specialty,
      bio: b.bio,
      avatarUrl: b.avatarUrl,
      averageRating: rank?.averageRating ?? 0,
      reviewsCount: rank?.reviewsCount ?? 0,
    };
  });

  return (
    <div className="min-h-screen flex flex-col">
      <PublicStorefrontHeader tenantName={tenant.name} tenantSlug={tenant.slug} />

      <main className="max-w-6xl mx-auto w-full px-5 sm:px-6 py-10 sm:py-14 flex-1">
        <div className="mb-10 pb-8 border-b border-white/[0.08] flex flex-col md:flex-row md:items-end justify-between gap-6">
          <div>
            <p className="text-xs font-medium uppercase tracking-[0.2em] text-[#d4b06a]">
              Reserva Online 24/7
            </p>
            <h1 className="text-3xl sm:text-5xl font-semibold tracking-[-0.035em] text-[#f5f5f7] mt-2">
              {tenant.name}
            </h1>
            {tenant.tagline && (
              <p className="text-sm sm:text-base text-[#86868b] mt-2">{tenant.tagline}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#86868b]">
            <FollowShopButton
              tenantId={tenant.id}
              initialFollowing={isFollowing}
              isClientSignedIn={isClientSignedIn}
            />
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.05] border border-white/[0.09] px-3.5 py-1.5 text-[#f5f5f7]">
              <Clock className="h-3.5 w-3.5 text-[#d4b06a]" />
              {openingHoursSummary}
            </span>
            {tenant.address && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.05] border border-white/[0.09] px-3.5 py-1.5">
                <MapPin className="h-3.5 w-3.5 text-[#d4b06a]" />
                {tenant.address}
              </span>
            )}
            {tenant.phone && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.05] border border-white/[0.09] px-3.5 py-1.5">
                <Phone className="h-3.5 w-3.5 text-[#d4b06a]" />
                {tenant.phone}
              </span>
            )}
          </div>
        </div>

        <PublicBookingFlow
          tenant={{
            slug: tenant.slug,
            name: tenant.name,
            currency: tenant.currency,
            locale: tenant.locale,
            depositRequired: tenant.depositRequired,
            depositPercent: tenant.depositPercent,
            publicRankingsEnabled: tenant.publicRankingsEnabled,
          }}
          services={activeServices}
          barbers={barbersWithRating}
          portfolioItems={portfolioItems}
          initialContact={clientContact}
          initialDate={new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)}
          minimumDate={new Date().toISOString().slice(0, 10)}
        />

        {publicProducts.length > 0 && (
          <section className="mt-12 border-t border-white/[0.08] pt-8" aria-labelledby="public-products">
            <h2 id="public-products" className="text-2xl font-semibold text-[#f5f5f7]">Productos de la barbería</h2>
            <p className="mt-2 text-sm text-[#a19d94]">Consulta los productos disponibles y cómpralos al visitar la barbería.</p>
            <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {publicProducts.map(product => (
                <article key={product.id} className="surface-card rounded-xl p-4">
                  <p className="text-xs text-[#a19d94]">{product.category}</p>
                  <h3 className="mt-1 font-medium text-[#f5f5f7]">{product.name}</h3>
                  <p className="mt-3 font-semibold text-[#d4b06a]">{formatCurrency(product.priceCents, tenant.currency, tenant.locale)}</p>
                  <p className="text-xs text-[#a19d94]">Disponible en tienda</p>
                </article>
              ))}
            </div>
          </section>
        )}
        <BarbershopReviewModule
          slug={tenant.slug}
          shopName={tenant.name}
          myCompletedBookings={myCompletedBookings}
        />

        {tenant.publicRankingsEnabled && rankings.length > 0 && (
          <section className="mt-16 pt-10 border-t border-white/[0.08]">
            <h2 className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#f5f5f7]">
              Ranking de Maestros Barberos
            </h2>
            <p className="text-xs sm:text-sm text-[#86868b] mt-1.5">
              Basado en reseñas verificadas de clientes tras completar su cita.
            </p>
            <div className="mt-6 border-y border-white/[0.1] divide-y divide-white/[0.1]">
              {rankings.map((row, idx) => (
                <div
                  key={row.barberId}
                  className="py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="flex items-baseline gap-4">
                    <span className="text-xs font-semibold text-[#d4b06a] tabular-nums w-6">
                      #{idx + 1}
                    </span>
                    <div>
                      <p className="text-base font-semibold tracking-[-0.015em] text-[#f5f5f7]">
                        {row.displayName}
                      </p>
                      <p className="text-xs text-[#86868b] mt-0.5">{row.specialty}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-5 sm:text-right pl-10 sm:pl-0">
                    <span className="text-xs text-[#86868b] tabular-nums">
                      {row.reviewsCount} reseñas · {row.servicesCount} servicios
                    </span>
                    <span className="inline-flex items-center gap-1 text-sm font-semibold text-[#e6c88a] tabular-nums">
                      <Star className="h-4 w-4 fill-[#d4b06a] text-[#d4b06a]" />
                      {row.averageRating > 0 ? row.averageRating.toFixed(1) : "Nuevo"}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
