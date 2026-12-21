"use client";

import { useMemo, useState } from "react";
import {
  ArrowUpRight,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Navigation,
  Search,
  Star,
  Users,
} from "lucide-react";
import { formatCurrency } from "@/lib/format";
import { FollowShopButton } from "@/components/booking/FollowShopButton";

export interface MarketplaceShopItem {
  id: string;
  slug: string;
  name: string;
  tagline: string | null;
  address: string | null;
  phone: string | null;
  currency: string;
  locale: string;
  barbersCount: number;
  servicesCount: number;
  reviewsCount: number;
  averageRating: number;
  minPriceCents: number | null;
  bookingUrl: string;
  walkinUrl: string;
  latitude: number | null;
  longitude: number | null;
  googleMapsUrl: string | null;
  isFollowing: boolean;
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((R * c).toFixed(2));
}

function buildDirectionsUrl(
  shop: MarketplaceShopItem,
  userCoords: { lat: number; lng: number } | null,
): string | null {
  if (shop.latitude !== null && shop.longitude !== null) {
    const origin = userCoords ? `&origin=${userCoords.lat},${userCoords.lng}` : "";
    return `https://www.google.com/maps/dir/?api=1${origin}&destination=${shop.latitude},${shop.longitude}`;
  }
  if (shop.googleMapsUrl) return shop.googleMapsUrl;
  if (shop.address) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
      `${shop.name} ${shop.address}`,
    )}`;
  }
  return null;
}

function buildOsmEmbedUrl(lat: number, lng: number): string {
  const delta = 0.008;
  const bbox = `${(lng - delta).toFixed(6)},${(lat - delta).toFixed(6)},${(lng + delta).toFixed(6)},${(lat + delta).toFixed(6)}`;
  return `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

export function MarketplaceClient({
  shops,
  isClientSignedIn = false,
}: {
  shops: MarketplaceShopItem[];
  isClientSignedIn?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<"rating" | "nearest" | "price" | "name">("rating");
  const [userCoords, setUserCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [openMapShopId, setOpenMapShopId] = useState<string | null>(null);

  function handleActivateLocation() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGeoError("Tu navegador no soporta geolocalización.");
      return;
    }
    setLocating(true);
    setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setUserCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setSortBy("nearest");
        setLocating(false);
      },
      () => {
        setLocating(false);
        setGeoError(
          "No pudimos acceder a tu ubicación. Activa el permiso de ubicación en tu navegador e intenta de nuevo.",
        );
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  const enriched = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = q
      ? shops.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            (s.address ?? "").toLowerCase().includes(q) ||
            (s.tagline ?? "").toLowerCase().includes(q),
        )
      : [...shops];

    const withDist = base.map((shop) => {
      const distanceKm =
        userCoords && shop.latitude !== null && shop.longitude !== null
          ? haversineKm(userCoords.lat, userCoords.lng, shop.latitude, shop.longitude)
          : null;
      return { shop, distanceKm };
    });

    if (sortBy === "nearest") {
      withDist.sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
    } else if (sortBy === "price") {
      withDist.sort(
        (a, b) => (a.shop.minPriceCents ?? Infinity) - (b.shop.minPriceCents ?? Infinity),
      );
    } else if (sortBy === "name") {
      withDist.sort((a, b) => a.shop.name.localeCompare(b.shop.name));
    } else {
      withDist.sort((a, b) => {
        if (b.shop.averageRating !== a.shop.averageRating) {
          return b.shop.averageRating - a.shop.averageRating;
        }
        return b.shop.reviewsCount - a.shop.reviewsCount;
      });
    }
    return withDist;
  }, [shops, query, sortBy, userCoords]);

  const nearestWithCoords =
    userCoords && enriched.length > 0 && enriched[0].distanceKm !== null ? enriched[0] : null;

  return (
    <div className="pt-8 space-y-6">
      {/* Location + Search & Sort Strip */}
      <div className="flex flex-col gap-4 pb-6 border-b border-white/[0.1]">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="h-4 w-4 text-[#86868b] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar por nombre, zona o estilo..."
              className="input-dark w-full rounded-full pl-10 pr-4 py-2.5 text-sm"
            />
          </div>

          <button
            type="button"
            disabled={locating}
            onClick={handleActivateLocation}
            className={`px-4 py-2.5 rounded-full text-xs font-medium inline-flex items-center justify-center gap-2 transition-colors ${
              userCoords
                ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "btn-gold"
            }`}
          >
            <LocateFixed className="h-3.5 w-3.5" />
            {locating
              ? "Obteniendo ubicación..."
              : userCoords
                ? "Ubicación activa · Más cercanas"
                : "Activar mi ubicación"}
          </button>
        </div>

        {geoError && (
          <div className="border-y border-red-500/35 bg-red-500/[0.08] px-4 py-2 text-xs text-red-300">
            {geoError}
          </div>
        )}

        {nearestWithCoords && (
          <div className="border border-[#d4b06a]/35 bg-[#d4b06a]/[0.06] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <p className="text-[11px] uppercase tracking-[0.16em] text-[#d4b06a] font-medium">
                Barbería más cercana a tu ubicación
              </p>
              <p className="text-sm font-semibold text-[#f5f5f7] mt-0.5">
                {nearestWithCoords.shop.name} · a {nearestWithCoords.distanceKm} km
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {buildDirectionsUrl(nearestWithCoords.shop, userCoords) && (
                <a
                  href={buildDirectionsUrl(nearestWithCoords.shop, userCoords) ?? "#"}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-gold px-4 py-1.5 rounded-full text-xs inline-flex items-center gap-1.5"
                >
                  <Navigation className="h-3.5 w-3.5" />
                  Cómo llegar
                </a>
              )}
              <a
                href={nearestWithCoords.shop.bookingUrl}
                className="btn-apple-white px-4 py-1.5 rounded-full text-xs"
              >
                Reservar ahora
              </a>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-[#86868b] mr-1 tabular-nums">
            {enriched.length} {enriched.length === 1 ? "barbería" : "barberías"}
          </span>
          {(
            [
              ...(userCoords ? [{ id: "nearest" as const, label: "Más cercanas" }] : []),
              { id: "rating" as const, label: "Mejor valoradas" },
              { id: "price" as const, label: "Menor precio" },
              { id: "name" as const, label: "A–Z" },
            ]
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setSortBy(opt.id)}
              className={`px-3 py-1.5 rounded-full transition-colors ${
                sortBy === opt.id
                  ? "bg-[#f5f5f7] text-black font-semibold"
                  : "text-[#86868b] hover:text-[#f5f5f7]"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Editorial Hairline Directory List */}
      {enriched.length === 0 ? (
        <div className="py-16 text-center text-sm text-[#86868b]">
          No encontramos barberías con ese criterio. Intenta con otra búsqueda.
        </div>
      ) : (
        <div className="divide-y divide-white/[0.1] border-b border-white/[0.1]">
          {enriched.map(({ shop, distanceKm }) => {
            const directionsUrl = buildDirectionsUrl(shop, userCoords);
            const hasCoords = shop.latitude !== null && shop.longitude !== null;
            const showMap = openMapShopId === shop.id && hasCoords;

            return (
              <article key={shop.id} className="py-7 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-3">
                      <h2 className="text-xl sm:text-2xl font-semibold tracking-[-0.025em] text-[#f5f5f7]">
                        {shop.name}
                      </h2>
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-[#e6c88a] tabular-nums">
                        <Star className="h-3.5 w-3.5 fill-[#d4b06a] text-[#d4b06a]" />
                        {shop.averageRating > 0 ? shop.averageRating.toFixed(1) : "Nuevo"}
                        {shop.reviewsCount > 0 && (
                          <span className="text-[#86868b] font-normal">({shop.reviewsCount})</span>
                        )}
                      </span>
                      {distanceKm !== null && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-0.5 rounded-full tabular-nums">
                          <Navigation className="h-3 w-3" />a {distanceKm} km
                        </span>
                      )}
                    </div>

                    {shop.tagline && (
                      <p className="text-sm text-[#86868b] mt-1.5 max-w-2xl">{shop.tagline}</p>
                    )}

                    <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-[#86868b]">
                      {shop.address && (
                        <span className="inline-flex items-center gap-1.5">
                          <MapPin className="h-3.5 w-3.5 text-[#d4b06a]" />
                          {shop.address}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <Users className="h-3.5 w-3.5 text-[#86868b]" />
                        {shop.barbersCount} {shop.barbersCount === 1 ? "barbero" : "barberos"} ·{" "}
                        {shop.servicesCount} servicios
                      </span>
                      {shop.minPriceCents !== null && (
                        <span className="text-[#f5f5f7] font-medium tabular-nums">
                          Desde {formatCurrency(shop.minPriceCents, shop.currency, shop.locale)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <FollowShopButton
                      tenantId={shop.id}
                      initialFollowing={shop.isFollowing}
                      isClientSignedIn={isClientSignedIn}
                      compact
                    />
                    {hasCoords && (
                      <button
                        type="button"
                        onClick={() => setOpenMapShopId(showMap ? null : shop.id)}
                        className="btn-ghost px-3.5 py-2 rounded-full text-xs inline-flex items-center gap-1.5"
                      >
                        <MapIcon className="h-3.5 w-3.5 text-[#d4b06a]" />
                        {showMap ? "Ocultar mapa" : "Ver mapa"}
                      </button>
                    )}
                    {directionsUrl && (
                      <a
                        href={directionsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-ghost px-3.5 py-2 rounded-full text-xs inline-flex items-center gap-1.5"
                      >
                        <Navigation className="h-3.5 w-3.5 text-[#d4b06a]" />
                        Cómo llegar
                      </a>
                    )}
                    <a
                      href={shop.bookingUrl}
                      className="btn-apple-white px-5 py-2 rounded-full text-xs flex items-center gap-1.5"
                    >
                      Reservar cita
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </a>
                  </div>
                </div>

                {showMap && shop.latitude !== null && shop.longitude !== null && (
                  <div className="pt-2">
                    <iframe
                      title={`Mapa de ${shop.name}`}
                      src={buildOsmEmbedUrl(shop.latitude, shop.longitude)}
                      className="w-full h-64 rounded-2xl border border-white/[0.12] bg-black"
                      loading="lazy"
                    />
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
