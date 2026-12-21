import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { Clock, MapPin, Phone, Star } from "lucide-react";
import { db } from "@/db";
import { barbers, services, tenants } from "@/db/schema";
import { getBarberRankings } from "@/modules/reviews/service";
import { listTenantPortfolio } from "@/modules/portfolio/service";
import { formatOpeningHoursSummary, getTenantOpeningHours } from "@/modules/schedules/service";
import { PublicBookingFlow } from "@/components/booking/PublicBookingFlow";
import { PublicStorefrontHeader } from "@/components/booking/PublicStorefrontHeader";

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

  const [activeServices, activeBarbers, rankings, portfolioItems, openingHours] = await Promise.all([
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
  ]);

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

          <div className="flex flex-wrap gap-2.5 text-xs text-[#86868b]">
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
