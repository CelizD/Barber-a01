"use client";

import { useMemo, useState } from "react";
import { ArrowUpRight, MapPin, Search, Star, Users } from "lucide-react";
import { formatCurrency } from "@/lib/format";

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
}

export function MarketplaceClient({ shops }: { shops: MarketplaceShopItem[] }) {
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<"rating" | "price" | "name">("rating");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? shops.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            (s.address ?? "").toLowerCase().includes(q) ||
            (s.tagline ?? "").toLowerCase().includes(q),
        )
      : [...shops];

    if (sortBy === "price") {
      list.sort((a, b) => (a.minPriceCents ?? Infinity) - (b.minPriceCents ?? Infinity));
    } else if (sortBy === "name") {
      list.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      list.sort((a, b) => {
        if (b.averageRating !== a.averageRating) return b.averageRating - a.averageRating;
        return b.reviewsCount - a.reviewsCount;
      });
    }
    return list;
  }, [shops, query, sortBy]);

  return (
    <div className="pt-8">
      {/* Search & Sort Strip */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-white/[0.1]">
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

        <div className="flex items-center gap-2 text-xs">
          <span className="text-[#86868b] mr-1 tabular-nums">
            {filtered.length} {filtered.length === 1 ? "barbería" : "barberías"}
          </span>
          {(
            [
              { id: "rating", label: "Mejor valoradas" },
              { id: "price", label: "Menor precio" },
              { id: "name", label: "A–Z" },
            ] as const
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

      {/* Editorial Hairline Directory List (no AI cards) */}
      {filtered.length === 0 ? (
        <div className="py-16 text-center text-sm text-[#86868b]">
          No encontramos barberías con ese criterio. Intenta con otra búsqueda.
        </div>
      ) : (
        <div className="divide-y divide-white/[0.1] border-b border-white/[0.1]">
          {filtered.map((shop) => (
            <article
              key={shop.id}
              className="py-7 flex flex-col md:flex-row md:items-center justify-between gap-6"
            >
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

              <div className="flex items-center gap-2.5 shrink-0">
                <a
                  href={shop.walkinUrl}
                  className="btn-ghost px-4 py-2 rounded-full text-xs"
                >
                  Fila Walk-in
                </a>
                <a
                  href={shop.bookingUrl}
                  className="btn-apple-white px-5 py-2 rounded-full text-xs flex items-center gap-1.5"
                >
                  Reservar cita
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
