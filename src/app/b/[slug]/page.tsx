import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { MapPin, Phone, Scissors, Star } from "lucide-react";
import { db } from "@/db";
import { barbers, services, tenants } from "@/db/schema";
import { getBarberRankings } from "@/modules/reviews/service";
import { listTenantPortfolio } from "@/modules/portfolio/service";
import { PublicBookingFlow } from "@/components/booking/PublicBookingFlow";
import { PwaControls } from "@/components/pwa/PwaControls";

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

  const [activeServices, activeBarbers, rankings, portfolioItems] = await Promise.all([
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
  ]);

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
      <header className="border-b border-white/[0.08] bg-[#09090b]/90 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5">
            <span className="h-8 w-8 rounded-md bg-[#c9a45c]/15 border border-[#c9a45c]/35 flex items-center justify-center text-[#c9a45c]">
              <Scissors className="h-4 w-4" />
            </span>
            <span className="font-serif text-lg font-semibold tracking-wide">{tenant.name}</span>
          </Link>
          <div className="flex items-center gap-2.5">
            <PwaControls tenantSlug={tenant.slug} compact />
            <Link
              href={`/b/${tenant.slug}/walkin`}
              className="btn-ghost px-3 py-1.5 rounded-md text-xs text-[#dfbe7a]"
            >
              Fila Walk-in (sin cita)
            </Link>
            <Link href="/login" className="text-xs text-[#a19d94] hover:text-[#f4f1ea]">
              Acceso equipo
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto w-full px-6 py-10 flex-1">
        <div className="mb-10 pb-8 border-b border-white/[0.08] flex flex-col md:flex-row md:items-end justify-between gap-6">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-[#c9a45c] font-semibold">
              Reserva Online 24/7
            </p>
            <h1 className="font-serif text-4xl sm:text-5xl font-semibold tracking-tight mt-2">
              {tenant.name}
            </h1>
            {tenant.tagline && <p className="text-sm text-[#a19d94] mt-2">{tenant.tagline}</p>}
          </div>

          <div className="flex flex-wrap gap-4 text-xs text-[#a19d94]">
            {tenant.address && (
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="h-3.5 w-3.5 text-[#c9a45c]" />
                {tenant.address}
              </span>
            )}
            {tenant.phone && (
              <span className="inline-flex items-center gap-1.5">
                <Phone className="h-3.5 w-3.5 text-[#c9a45c]" />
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
            <h2 className="font-serif text-2xl font-semibold">Ranking de Maestros Barberos</h2>
            <p className="text-xs text-[#a19d94] mt-1">
              Basado en reseñas verificadas de clientes tras completar su cita.
            </p>
            <div className="mt-5 grid grid-cols-1 md:grid-cols-3 gap-4">
              {rankings.map((row, idx) => (
                <div key={row.barberId} className="surface-card rounded-lg p-5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#c9a45c]">#{idx + 1}</span>
                    <span className="inline-flex items-center gap-1 text-sm font-semibold text-[#dfbe7a]">
                      <Star className="h-4 w-4 fill-[#c9a45c] text-[#c9a45c]" />
                      {row.averageRating > 0 ? row.averageRating.toFixed(1) : "Nuevo"}
                    </span>
                  </div>
                  <p className="mt-2 font-medium text-[#f4f1ea]">{row.displayName}</p>
                  <p className="text-xs text-[#a19d94] mt-0.5">{row.specialty}</p>
                  <p className="text-xs text-[#a19d94] mt-3">
                    {row.reviewsCount} reseñas · {row.servicesCount} servicios completados
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
