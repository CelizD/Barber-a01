"use client";

import { useEffect, useState } from "react";
import { useDashboardMobileNav } from "./DashboardShell";
import { Camera, Sparkles, Star, Trash2, Upload } from "lucide-react";
import type { PortfolioItemView } from "@/modules/portfolio/service";

interface BarberOption {
  id: string;
  displayName: string;
}

interface ServiceOption {
  id: string;
  name: string;
}

interface Props {
  barbers: BarberOption[];
  services: ServiceOption[];
}

const STYLE_TAGS = ["Fade", "Barba", "Clásico", "Diseño", "Tijera", "Color"];

function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 960;
        let width = img.width;
        let height = img.height;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Canvas no disponible"));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      img.onerror = () => reject(new Error("Archivo de imagen inválido"));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error("Error leyendo el archivo"));
    reader.readAsDataURL(file);
  });
}

export function PortfolioPanel({ barbers, services }: Props) {
  const { sessionScope } = useDashboardMobileNav();
  const [items, setItems] = useState<PortfolioItemView[]>([]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setItems([]);
      setLoadState("loading");
      try {
        const res = await fetch("/api/portfolio", { cache: "no-store", signal: controller.signal });
        if (!res.ok) throw new Error("Portfolio unavailable");
        const data = await res.json();
        if (!Array.isArray(data.items) || (sessionScope && data.scope !== sessionScope)) throw new Error("Invalid portfolio scope");
        if (!controller.signal.aborted) {
          setItems(data.items);
          setLoadState("ready");
        }
      } catch {
        if (!controller.signal.aborted) setLoadState("error");
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt, sessionScope]);
  const [filterBarberId, setFilterBarberId] = useState<string>("ALL");

  const [barberId, setBarberId] = useState<string>(barbers[0]?.id ?? "");
  const [serviceId, setServiceId] = useState<string>("");
  const [title, setTitle] = useState<string>("");
  const [styleTag, setStyleTag] = useState<string>("Fade");
  const [caption, setCaption] = useState<string>("");
  const [imageUrl, setImageUrl] = useState<string>("");
  const [isFeatured, setIsFeatured] = useState<boolean>(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const visibleItems =
    filterBarberId === "ALL" ? items : items.filter((i) => i.barberId === filterBarberId);

  async function handleFileSelect(file: File | null) {
    if (!file) return;
    setFeedback(null);
    try {
      const dataUrl = await compressImageToDataUrl(file);
      setImageUrl(dataUrl);
    } catch {
      setFeedback("No se pudo procesar la foto seleccionada. Intenta con JPG o PNG.");
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!imageUrl.trim()) {
      setFeedback("Sube una foto o pega una URL de imagen antes de publicar.");
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/portfolio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          barberId,
          serviceId: serviceId || null,
          title,
          styleTag,
          caption,
          imageUrl,
          isFeatured,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error ?? "No se pudo publicar la foto");
        return;
      }
      setItems(data.items ?? []);
      setTitle("");
      setCaption("");
      setImageUrl("");
      setIsFeatured(false);
      setFeedback("Foto publicada en el portafolio público de /b/[slug].");
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleFeatured(item: PortfolioItemView) {
    const res = await fetch(`/api/portfolio/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isFeatured: !item.isFeatured }),
    });
    if (res.ok) {
      const data = await res.json();
      setItems(data.items ?? []);
    }
  }

  async function handleDelete(itemId: string) {
    const res = await fetch(`/api/portfolio/${itemId}`, { method: "DELETE" });
    if (res.ok) {
      const data = await res.json();
      setItems(data.items ?? []);
      setFeedback("Foto eliminada del portafolio.");
    }
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2.5 text-xs text-[#dfbe7a]">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Upload / Publish Form */}
        <form onSubmit={handleCreate} className="lg:col-span-5 surface-card rounded-xl p-6 space-y-4 h-fit">
          <h2 className="font-serif text-2xl font-semibold flex items-center gap-2">
            <Camera className="h-5 w-5 text-[#c9a45c]" />
            Publicar corte en portafolio
          </h2>
          <p className="text-xs text-[#a19d94]">
            Las fotos aparecen de inmediato en la página pública de reservas con botón directo para agendar con el barbero.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Barbero *</label>
              <select
                required
                value={barberId}
                onChange={(e) => setBarberId(e.target.value)}
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              >
                {barbers.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.displayName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Servicio vinculado</label>
              <select
                value={serviceId}
                onChange={(e) => setServiceId(e.target.value)}
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              >
                <option value="">Opcional</option>
                {services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Título del corte *</label>
              <input
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ej. Mid Skin Fade + Barba"
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Etiqueta de estilo</label>
              <select
                value={styleTag}
                onChange={(e) => setStyleTag(e.target.value)}
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              >
                {STYLE_TAGS.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs text-[#a19d94] mb-1">Foto del corte *</label>
            <label className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-[#c9a45c]/40 bg-[#111115] px-4 py-3 text-xs text-[#dfbe7a] cursor-pointer hover:border-[#c9a45c]">
              <Upload className="h-4 w-4" />
              <span>Subir foto desde dispositivo (JPG / PNG / WebP)</span>
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => handleFileSelect(e.target.files?.[0] ?? null)}
              />
            </label>
            <input
              value={imageUrl.startsWith("data:") ? "" : imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              placeholder="O pega una URL pública https://..."
              className="input-dark w-full rounded-md px-3 py-2 text-xs mt-2"
            />
            {imageUrl && (
              <div className="mt-2 relative rounded-lg overflow-hidden border border-white/10 h-36 bg-[#09090b]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={imageUrl} alt="Vista previa" className="h-full w-full object-cover" />
              </div>
            )}
          </div>

          <textarea
            rows={2}
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Descripción breve (opcional)"
            className="input-dark w-full rounded-md px-3 py-2 text-sm"
          />

          <label className="flex items-center gap-2 text-xs text-[#a19d94] cursor-pointer">
            <input
              type="checkbox"
              checked={isFeatured}
              onChange={(e) => setIsFeatured(e.target.checked)}
              className="rounded border-white/20"
            />
            <span>Marcar como corte destacado (aparece primero en la galería)</span>
          </label>

          <button type="submit" disabled={saving || loadState !== "ready"} className="btn-gold disabled:opacity-40 w-full py-2.5 rounded-md text-sm">
            {saving ? "Publicando..." : "Publicar en galería"}
          </button>
        </form>

        {/* Gallery List */}
        <div className="lg:col-span-7 surface-card rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-serif text-xl font-semibold">
              Fotos publicadas ({visibleItems.length})
            </h3>
            <select
              value={filterBarberId}
              onChange={(e) => setFilterBarberId(e.target.value)}
              className="input-dark rounded-md px-3 py-1.5 text-xs"
            >
              <option value="ALL">Todos los barberos</option>
              {barbers.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.displayName}
                </option>
              ))}
            </select>
          </div>

          {loadState === "loading" ? <p role="status" className="text-sm text-[#a19d94]">Cargando fotos…</p>
          : loadState === "error" ? <p role="alert" className="text-sm text-[#a19d94]">No se pudieron cargar las fotos. <button type="button" className="underline" onClick={() => setAttempt(n => n + 1)}>Reintentar</button></p>
          : visibleItems.length === 0 ? (
            <p className="text-sm text-[#a19d94]">
              Aún no hay fotos en el portafolio. Sube el primer corte real para potenciar tus reservas online.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {visibleItems.map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-white/[0.08] bg-[#111115] overflow-hidden flex flex-col"
                >
                  <div className="relative aspect-[4/3] bg-[#09090b]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={item.imageUrl}
                      loading="lazy"
                      decoding="async"
                      alt={item.title}
                      className="h-full w-full object-cover"
                    />
                    {item.isFeatured && (
                      <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-[#09090b]/85 border border-[#c9a45c]/50 px-2 py-0.5 text-[10px] font-semibold text-[#dfbe7a]">
                        <Sparkles className="h-3 w-3" />
                        Destacado
                      </span>
                    )}
                  </div>
                  <div className="p-3.5 flex-1 flex flex-col justify-between gap-2">
                    <div>
                      <p className="font-medium text-sm text-[#f4f1ea]">{item.title}</p>
                      <p className="text-xs text-[#c9a45c]">
                        {item.barberName}
                        {item.styleTag ? ` · ${item.styleTag}` : ""}
                      </p>
                    </div>
                    <div className="flex items-center justify-between pt-2 border-t border-white/[0.06]">
                      <button
                        type="button"
                        onClick={() => handleToggleFeatured(item)}
                        className={`text-[11px] inline-flex items-center gap-1 ${
                          item.isFeatured ? "text-[#dfbe7a]" : "text-[#a19d94] hover:text-[#f4f1ea]"
                        }`}
                      >
                        <Star className={`h-3.5 w-3.5 ${item.isFeatured ? "fill-[#c9a45c]" : ""}`} />
                        {item.isFeatured ? "Destacado" : "Destacar"}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(item.id)}
                        className="text-[11px] text-red-300 hover:underline inline-flex items-center gap-1"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Eliminar
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
