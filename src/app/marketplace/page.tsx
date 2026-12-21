import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { BrandMark } from "@/components/brand/BarbertheusBrand";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { barbers, reviews, services, tenants } from "@/db/schema";
import { getSession } from "@/lib/auth/session";
import {
  listAllTenantLocations,
  listFollowedTenantIds,
} from "@/modules/client-portal/service";
import {
  getConfiguredBookingHost,
  getConfiguredMarketplaceHost,
  normalizeHost,
  getConfiguredMarketingHost,
  getConfiguredSaasHost,
} from "@/lib/security/hosts";
import { MarketplaceClient, type MarketplaceShopItem } from "@/components/marketplace/MarketplaceClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Marketplace de Barberías — Vorantheus Barber",
  description:
    "Explora las barberías disponibles en Vorantheus, activa tu ubicación para encontrar la más cercana y reserva tu cita 24/7.",
};

export default async function MarketplacePage() {
  const [activeTenants, activeBarbers, activeServices, publishedReviews, locationsMap, session] =
    await Promise.all([
      db.select().from(tenants).where(eq(tenants.status, "ACTIVE")),
      db.select().from(barbers).where(eq(barbers.isActive, true)),
      db.select().from(services).where(eq(services.isActive, true)),
      db.select().from(reviews).where(and(eq(reviews.moderationStatus, "PUBLISHED"))),
      listAllTenantLocations(),
      getSession(),
    ]);

  const isClientSignedIn = session?.role === "CLIENT";
  const followedIds =
    isClientSignedIn && session
      ? new Set(await listFollowedTenantIds(session.sub).catch(() => []))
      : new Set<string>();

  const marketplaceHost = getConfiguredMarketplaceHost();
  const requestHeaders = await headers();
  const host = normalizeHost(requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host"));
  const saas = getConfiguredSaasHost();
  // Public traffic has a canonical marketplace host; authenticated client navigation
  // remains on the SaaS host so the host-only session cookie is never lost.
  if (!isClientSignedIn && marketplaceHost && saas && host === saas && host !== marketplaceHost) {
    redirect(`https://${marketplaceHost}`);
  }
  const bookingHost = isClientSignedIn && host === saas ? null : getConfiguredBookingHost();
  const marketingHost = getConfiguredMarketingHost();
  const saasHost = getConfiguredSaasHost();

  const shops: MarketplaceShopItem[] = activeTenants.map((tenant) => {
    const shopBarbers = activeBarbers.filter((b) => b.tenantId === tenant.id);
    const shopServices = activeServices.filter((s) => s.tenantId === tenant.id);
    const shopReviews = publishedReviews.filter((r) => r.tenantId === tenant.id);
    const loc = locationsMap.get(tenant.id);

    const avgRating =
      shopReviews.length > 0
        ? shopReviews.reduce((acc, r) => acc + r.rating, 0) / shopReviews.length
        : 0;
    const minPriceCents =
      shopServices.length > 0 ? Math.min(...shopServices.map((s) => s.priceCents)) : null;

    const bookingBase = bookingHost ? `https://${bookingHost}` : "";
    const bookingUrl = bookingHost ? `${bookingBase}/${tenant.slug}` : `/b/${tenant.slug}`;
    const walkinUrl = bookingHost
      ? `${bookingBase}/${tenant.slug}/walkin`
      : `/b/${tenant.slug}/walkin`;

    return {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      tagline: tenant.tagline,
      address: tenant.address,
      phone: tenant.phone,
      currency: tenant.currency,
      locale: tenant.locale,
      barbersCount: shopBarbers.length,
      servicesCount: shopServices.length,
      reviewsCount: shopReviews.length,
      averageRating: avgRating,
      minPriceCents,
      bookingUrl,
      walkinUrl,
      latitude: loc?.latitude ?? null,
      longitude: loc?.longitude ?? null,
      googleMapsUrl: loc?.googleMapsUrl ?? null,
      isFollowing: followedIds.has(tenant.id),
    };
  });

  // Sort by rating desc, then reviewsCount desc, then name asc
  shops.sort((a, b) => {
    if (b.averageRating !== a.averageRating) return b.averageRating - a.averageRating;
    if (b.reviewsCount !== a.reviewsCount) return b.reviewsCount - a.reviewsCount;
    return a.name.localeCompare(b.name);
  });

  const homeUrl = marketingHost ? `https://${marketingHost}` : "/";
  const saasLoginUrl = saasHost ? `https://${saasHost}/login` : "/login";
  const clientPortalUrl = saasHost
    ? `https://${saasHost}/${isClientSignedIn ? "dashboard/client" : "clientes"}`
    : isClientSignedIn
      ? "/dashboard/client"
      : "/clientes";

  return (
    <div className="min-h-screen flex flex-col bg-black text-[#f5f5f7]">
      <header className="apple-nav sticky top-0 z-30">
        <div className="max-w-5xl mx-auto px-5 sm:px-6 h-14 flex items-center justify-between gap-3">
          <Link href="/marketplace" className="flex items-center gap-2.5 group">
            <BrandMark />
            <span className="text-[15px] font-semibold tracking-[-0.02em]">
              BARBERTHEUS <span className="text-[#86868b] font-normal">Marketplace</span>
            </span>
          </Link>

          <nav className="flex items-center gap-2.5">
            <a
              href={homeUrl}
              className="text-xs text-[#86868b] hover:text-[#f5f5f7] transition-colors hidden md:inline"
            >
              ¿Tienes una barbería?
            </a>
            <a
              href={clientPortalUrl}
              className="btn-ghost px-3.5 py-1.5 rounded-full text-xs text-[#e6c88a] border-[#d4b06a]/30"
            >
              {isClientSignedIn ? "Mi cuenta cliente" : "Sesión de clientes"}
            </a>
            <a
              href={saasLoginUrl}
              className="btn-ghost px-3.5 py-1.5 rounded-full text-xs hidden sm:inline-flex"
            >
              Acceso negocio
            </a>
          </nav>
        </div>
      </header>

      <main className="max-w-5xl mx-auto w-full px-5 sm:px-6 py-12 sm:py-16 flex-1">
        <div className="pb-10 border-b border-white/[0.1]">
          <p className="text-xs font-medium uppercase tracking-[0.2em] text-[#d4b06a]">
            Directorio Oficial · Reserva 24/7
          </p>
          <h1 className="text-3xl sm:text-5xl font-semibold tracking-[-0.035em] leading-[1.06] text-[#f5f5f7] mt-3 max-w-2xl">
            Encuentra tu barbería más cercana y agenda en segundos.
          </h1>
          <p className="text-sm sm:text-base text-[#86868b] mt-3 max-w-xl">
            Activa tu ubicación para ordenar las barberías por distancia, abrir el mapa y seguir a
            tus favoritas para recibir ofertas exclusivas.
          </p>
        </div>

        <MarketplaceClient shops={shops} isClientSignedIn={isClientSignedIn} />
      </main>

      <footer className="border-t border-white/[0.08] py-8">
        <div className="max-w-5xl mx-auto px-5 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-[#86868b]">
          <span>© {new Date().getFullYear()} Vorantheus Barber Marketplace.</span>
          <a href={homeUrl} className="hover:text-[#f5f5f7] transition-colors">
            Registra tu barbería en Vorantheus →
          </a>
        </div>
      </footer>
    </div>
  );
}
