"use client";

import { useMemo, useState } from "react";
import { Camera, Scissors, Sparkles, X } from "lucide-react";
import type { PortfolioItemView } from "@/modules/portfolio/service";

interface Props {
  items: PortfolioItemView[];
  onSelectStyle: (barberId: string, serviceId: string | null) => void;
}

export function PublicPortfolioGallery({ items, onSelectStyle }: Props) {
  const [selectedBarberFilter, setSelectedBarberFilter] = useState<string>("ALL");
  const [lightboxItem, setLightboxItem] = useState<PortfolioItemView | null>(null);

  const barbersInGallery = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items) {
      map.set(item.barberId, item.barberName);
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [items]);

  const filtered = useMemo(() => {
    if (selectedBarberFilter === "ALL") return items;
    return items.filter((item) => item.barberId === selectedBarberFilter);
  }, [items, selectedBarberFilter]);

  if (items.length === 0) {
    return null;
  }

  return (
    <section className="mt-16 pt-10 border-t border-white/[0.08]">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-[#c9a45c] font-semibold flex items-center gap-1.5">
            <Camera className="h-3.5 w-3.5" />
            <span>Portafolio real</span>
          </p>
          <h2 className="font-serif text-3xl font-semibold mt-1">
            Galería de cortes por barbero
          </h2>
          <p className="text-xs text-[#a19d94] mt-1">
            Explora trabajos reales de nuestro equipo y reserva directamente con el barbero que prefieras.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setSelectedBarberFilter("ALL")}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
              selectedBarberFilter === "ALL"
                ? "bg-[#c9a45c] text-[#09090b] font-semibold"
                : "btn-ghost text-[#a19d94]"
            }`}
          >
            Todos ({items.length})
          </button>
          {barbersInGallery.map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => setSelectedBarberFilter(b.id)}
              className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                selectedBarberFilter === b.id
                  ? "bg-[#c9a45c] text-[#09090b] font-semibold"
                  : "btn-ghost text-[#a19d94]"
              }`}
            >
              {b.name}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {filtered.map((item) => (
          <article
            key={item.id}
            className="surface-card rounded-xl overflow-hidden flex flex-col group"
          >
            <button
              type="button"
              onClick={() => setLightboxItem(item)}
              className="relative aspect-square w-full overflow-hidden bg-[#111115] text-left"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={item.imageUrl}
                alt={`${item.title} por ${item.barberName}`}
                className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
              />
              {item.isFeatured && (
                <span className="absolute top-2.5 left-2.5 inline-flex items-center gap-1 rounded-full bg-[#09090b]/85 border border-[#c9a45c]/50 px-2.5 py-0.5 text-[10px] font-semibold text-[#dfbe7a]">
                  <Sparkles className="h-3 w-3" />
                  Destacado
                </span>
              )}
              {item.styleTag && (
                <span className="absolute bottom-2.5 left-2.5 rounded-full bg-[#09090b]/80 px-2.5 py-0.5 text-[10px] font-medium text-[#f4f1ea]">
                  {item.styleTag}
                </span>
              )}
            </button>

            <div className="p-4 flex-1 flex flex-col justify-between gap-3">
              <div>
                <h3 className="font-medium text-sm text-[#f4f1ea] leading-snug">{item.title}</h3>
                <p className="text-xs text-[#c9a45c] mt-0.5">{item.barberName}</p>
                {item.caption && (
                  <p className="text-xs text-[#a19d94] mt-1.5 line-clamp-2">{item.caption}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => onSelectStyle(item.barberId, item.serviceId)}
                className="btn-ghost w-full py-2 rounded-md text-xs font-medium text-[#dfbe7a] flex items-center justify-center gap-1.5"
              >
                <Scissors className="h-3.5 w-3.5" />
                Reservar este estilo
              </button>
            </div>
          </article>
        ))}
      </div>

      {/* Lightbox Modal */}
      {lightboxItem && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setLightboxItem(null)}
        >
          <div
            className="surface-card rounded-xl max-w-2xl w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="relative bg-[#09090b] max-h-[65vh] overflow-hidden flex items-center justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={lightboxItem.imageUrl}
                alt={lightboxItem.title}
                className="max-h-[65vh] w-full object-contain"
              />
              <button
                type="button"
                onClick={() => setLightboxItem(null)}
                className="absolute top-3 right-3 h-8 w-8 rounded-full bg-[#09090b]/80 border border-white/15 flex items-center justify-center text-[#f4f1ea] hover:border-[#c9a45c]"
                aria-label="Cerrar vista previa"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="font-serif text-xl font-semibold text-[#f4f1ea]">
                  {lightboxItem.title}
                </h3>
                <p className="text-xs text-[#c9a45c] mt-0.5">
                  Barbero: {lightboxItem.barberName}
                  {lightboxItem.serviceName ? ` · ${lightboxItem.serviceName}` : ""}
                </p>
                {lightboxItem.caption && (
                  <p className="text-xs text-[#a19d94] mt-1.5">{lightboxItem.caption}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  onSelectStyle(lightboxItem.barberId, lightboxItem.serviceId);
                  setLightboxItem(null);
                }}
                className="btn-gold px-4 py-2.5 rounded-md text-xs shrink-0"
              >
                Reservar con {lightboxItem.barberName}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
