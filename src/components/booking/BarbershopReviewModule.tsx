"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Search, Star } from "lucide-react";

interface PendingCompletedBooking {
  folio: string;
  barberName: string;
  serviceName: string;
  startsAt: string;
}

interface LookupResult {
  folio: string;
  barberName: string;
  serviceName: string;
  startsAt: string;
  status: string;
  alreadyReviewed: boolean;
  existingRating: number | null;
  canReview: boolean;
}

interface Props {
  slug: string;
  shopName: string;
  isClientSignedIn: boolean;
  myCompletedBookings?: PendingCompletedBooking[];
}

export function BarbershopReviewModule({ slug, shopName, isClientSignedIn, myCompletedBookings = [] }: Props) {
  const router = useRouter();
  const [folioInput, setFolioInput] = useState("");
  const [lookup, setLookup] = useState<LookupResult | null>(null);
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedMsg, setSubmittedMsg] = useState<string | null>(null);

  async function lookupFolio(targetFolio: string) {
    const cleaned = targetFolio.trim();
    if (!cleaned) return;
    setBusy(true);
    setError(null);
    setSubmittedMsg(null);
    setLookup(null);
    try {
      const res = await fetch(
        `/api/public/${slug}/reviews/by-folio?folio=${encodeURIComponent(cleaned)}`,
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "No encontramos una cita con ese folio.");
        return;
      }
      setLookup(data as LookupResult);
      setFolioInput(data.folio);
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitReview(e: React.FormEvent) {
    e.preventDefault();
    if (!lookup) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/public/${slug}/reviews/by-folio`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folio: lookup.folio,
          rating,
          comment: comment.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "No fue posible enviar tu calificación.");
        return;
      }
      setSubmittedMsg(
        `¡Gracias! Tu calificación de ${rating}★ para ${lookup.barberName} ya suma en el ranking de ${shopName}.`,
      );
      setLookup(null);
      setFolioInput("");
      setComment("");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      id="calificar-barbero"
      className="mt-16 pt-10 border-t border-white/[0.09] space-y-6"
    >
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-[0.2em] text-[#d4b06a]">
            Reseñas Verificadas
          </p>
          <h2 className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#f5f5f7] mt-1">
            ¿Terminaste tu corte? Califica a tu barbero
          </h2>
          <p className="text-xs sm:text-sm text-[#86868b] mt-1">
            Usa el folio de una cita de tu historial verificado o abre el enlace privado de calificación de tu reserva.
          </p>
        </div>

        {isClientSignedIn && <form
          onSubmit={(e) => {
            e.preventDefault();
            void lookupFolio(folioInput);
          }}
          className="flex items-center gap-2 w-full md:w-auto"
        >
          <div className="relative flex-1 md:w-64">
            <Search className="h-3.5 w-3.5 text-[#86868b] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={folioInput}
              onChange={(e) => setFolioInput(e.target.value)}
              placeholder="Folio ej. VB-4F9A2C1E"
              className="input-dark w-full rounded-full pl-9 pr-4 py-2 text-xs sm:text-sm font-mono uppercase"
            />
          </div>
          <button
            type="submit"
            disabled={busy || !folioInput.trim()}
            className="btn-apple-white px-4 py-2 rounded-full text-xs shrink-0 disabled:opacity-40"
          >
            {busy ? "Buscando..." : "Buscar folio"}
          </button>
        </form>}
      </div>

      {/* Shortcut for signed-in clients with completed appointments at this shop */}
      {myCompletedBookings.length > 0 && !lookup && (
        <div className="space-y-2">
          <p className="text-xs text-[#86868b]">
            Tus cortes completados pendientes de calificar en {shopName}:
          </p>
          <div className="flex flex-wrap gap-2">
            {myCompletedBookings.map((b) => (
              <button
                key={b.folio}
                type="button"
                onClick={() => void lookupFolio(b.folio)}
                className="btn-ghost px-3.5 py-2 rounded-full text-xs inline-flex items-center gap-2"
              >
                <Star className="h-3.5 w-3.5 text-[#d4b06a]" />
                <span>
                  {b.barberName} · {b.serviceName} ({b.folio})
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="border-y border-red-500/35 bg-red-500/[0.08] px-4 py-2.5 text-xs text-red-300">
          {error}
        </div>
      )}

      {submittedMsg && (
        <div className="border-y border-emerald-500/35 bg-emerald-500/[0.08] px-4 py-3 text-xs sm:text-sm text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{submittedMsg}</span>
        </div>
      )}

      {lookup && (
        <div className="border-y border-[#d4b06a]/30 bg-[#d4b06a]/[0.04] py-6 px-4 sm:px-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[11px] uppercase tracking-[0.16em] text-[#d4b06a]">
                Cita verificada · {lookup.folio}
              </p>
              <h3 className="text-lg font-semibold text-[#f5f5f7] mt-0.5">
                {lookup.barberName} — {lookup.serviceName}
              </h3>
              <p className="text-xs text-[#86868b] mt-0.5">
                {new Date(lookup.startsAt).toLocaleString("es-MX")}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setLookup(null)}
              className="text-xs text-[#86868b] hover:text-[#f5f5f7]"
            >
              Cerrar
            </button>
          </div>

          {lookup.alreadyReviewed ? (
            <p className="text-xs text-emerald-300">
              Esta cita ya fue calificada con {lookup.existingRating}★. ¡Gracias por tu opinión!
            </p>
          ) : !lookup.canReview ? (
            <p className="text-xs text-amber-300">
              Estado actual: <strong>{lookup.status}</strong>. Podrás enviar tu calificación en cuanto tu barbero o recepción marque el corte como completado.
            </p>
          ) : (
            <form onSubmit={handleSubmitReview} className="space-y-4">
              <div>
                <p className="text-xs text-[#86868b] mb-2">Tu calificación para {lookup.barberName}:</p>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setRating(n)}
                      className="p-1 transition-transform hover:scale-110"
                      aria-label={`${n} estrellas`}
                    >
                      <Star
                        className={`h-7 w-7 ${
                          n <= rating
                            ? "fill-[#d4b06a] text-[#d4b06a]"
                            : "text-white/25"
                        }`}
                      />
                    </button>
                  ))}
                  <span className="ml-2 text-sm font-semibold text-[#e6c88a] tabular-nums">
                    {rating} / 5
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-xs text-[#86868b] mb-1">
                  Comentario sobre tu experiencia (opcional)
                </label>
                <textarea
                  rows={2}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Ej. Excelente degradado, puntualidad y buen trato."
                  className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="btn-gold px-6 py-2.5 rounded-full text-sm disabled:opacity-50"
              >
                {busy ? "Publicando..." : "Publicar calificación"}
              </button>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
