"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, Star } from "lucide-react";

interface Props {
  slug: string;
  token: string;
  barberName: string;
  serviceName: string;
}

export function ReviewFormClient({ slug, token, barberName, serviceName }: Props) {
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/public/${slug}/reviews/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rating, comment }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "No se pudo guardar tu calificación");
        return;
      }
      setSubmitted(true);
    } finally {
      setBusy(false);
    }
  }

  if (submitted) {
    return (
      <div className="surface-card rounded-xl p-8 max-w-lg mx-auto text-center">
        <CheckCircle2 className="h-8 w-8 text-[#c9a45c] mx-auto mb-3" />
        <h1 className="font-serif text-3xl font-semibold">¡Gracias por tu calificación!</h1>
        <p className="text-sm text-[#a19d94] mt-2">
          Tu reseña para {barberName} ya forma parte del ranking verificado.
        </p>
        <Link href={`/b/${slug}`} className="btn-gold inline-block mt-6 px-5 py-2.5 rounded-md text-sm">
          Volver a la barbería
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="surface-card rounded-xl p-8 max-w-lg mx-auto">
      <p className="text-xs uppercase tracking-[0.2em] text-[#c9a45c] font-semibold">
        Califica tu experiencia
      </p>
      <h1 className="font-serif text-3xl font-semibold mt-1">{barberName}</h1>
      <p className="text-sm text-[#a19d94] mt-1">{serviceName}</p>

      <div className="mt-6 flex items-center gap-2">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => setRating(n)}
            aria-label={`${n} estrellas`}
            className="p-1"
          >
            <Star
              className={`h-8 w-8 transition-colors ${
                n <= rating ? "fill-[#c9a45c] text-[#c9a45c]" : "text-white/20"
              }`}
            />
          </button>
        ))}
      </div>

      <div className="mt-5">
        <label htmlFor="review-comment" className="block text-xs text-[#a19d94] mb-1.5">
          Comentario opcional
        </label>
        <textarea
          id="review-comment"
          rows={3}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder="¿Cómo estuvo el corte, puntualidad y atención?"
          className="input-dark w-full rounded-md px-3.5 py-2.5 text-sm"
        />
      </div>

      {error && (
        <div className="mt-4 rounded-md bg-red-500/10 border border-red-500/30 px-3.5 py-2 text-xs text-red-300">
          {error}
        </div>
      )}

      <button type="submit" disabled={busy} className="btn-gold w-full mt-5 py-3 rounded-md text-sm">
        {busy ? "Enviando..." : "Enviar calificación"}
      </button>
    </form>
  );
}
