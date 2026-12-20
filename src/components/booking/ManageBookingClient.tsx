"use client";

import { useState } from "react";
import Link from "next/link";
import { Calendar, CheckCircle2, XCircle } from "lucide-react";

interface Props {
  slug: string;
  token: string;
  initialBooking: {
    id: string;
    startsAt: string;
    status: string;
    barberId: string;
    serviceId: string;
    barberName: string;
    serviceName: string;
    clientName: string;
  };
}

export function ManageBookingClient({ slug, token, initialBooking }: Props) {
  const [booking, setBooking] = useState(initialBooking);
  const [newDate, setNewDate] = useState("");
  const [slots, setSlots] = useState<{ startsAt: string; label: string }[]>([]);
  const [selectedSlot, setSelectedSlot] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function loadSlots(dateYmd: string) {
    setNewDate(dateYmd);
    setSelectedSlot("");
    if (!dateYmd) return;
    const res = await fetch(
      `/api/public/${slug}/availability?barberId=${booking.barberId}&serviceId=${booking.serviceId}&date=${dateYmd}`,
    );
    const data = await res.json();
    setSlots(Array.isArray(data.slots) ? data.slots : []);
  }

  async function handleReschedule() {
    if (!selectedSlot) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/public/${slug}/bookings/${token}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reschedule", newStartsAtIso: selectedSlot }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "No fue posible reprogramar");
        return;
      }
      setBooking((prev) => ({ ...prev, startsAt: data.booking.startsAt }));
      setMessage("Tu cita fue reprogramada correctamente.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/public/${slug}/bookings/${token}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "No fue posible cancelar");
        return;
      }
      setBooking((prev) => ({ ...prev, status: "CANCELLED" }));
      setMessage("Cita cancelada correctamente.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="surface-card rounded-xl p-8 max-w-xl mx-auto">
      <p className="text-xs uppercase tracking-[0.2em] text-[#c9a45c] font-semibold">
        Autoservicio de cita
      </p>
      <h1 className="font-serif text-3xl font-semibold mt-1">Hola, {booking.clientName}</h1>

      <dl className="mt-5 grid grid-cols-2 gap-4 border-y border-white/[0.08] py-4 text-sm">
        <div>
          <dt className="text-[#a19d94]">Servicio</dt>
          <dd className="font-medium mt-0.5">{booking.serviceName}</dd>
        </div>
        <div>
          <dt className="text-[#a19d94]">Barbero</dt>
          <dd className="font-medium mt-0.5">{booking.barberName}</dd>
        </div>
        <div>
          <dt className="text-[#a19d94]">Fecha y hora</dt>
          <dd className="font-medium mt-0.5">
            {new Date(booking.startsAt).toLocaleString("es-MX")}
          </dd>
        </div>
        <div>
          <dt className="text-[#a19d94]">Estado</dt>
          <dd className="font-semibold text-[#c9a45c] mt-0.5">{booking.status}</dd>
        </div>
      </dl>

      {message && (
        <div className="mt-4 flex items-center gap-2 rounded-md bg-emerald-500/10 border border-emerald-500/30 px-3.5 py-2.5 text-sm text-emerald-300">
          <CheckCircle2 className="h-4 w-4" />
          <span>{message}</span>
        </div>
      )}
      {error && (
        <div className="mt-4 flex items-center gap-2 rounded-md bg-red-500/10 border border-red-500/30 px-3.5 py-2.5 text-sm text-red-300">
          <XCircle className="h-4 w-4" />
          <span>{error}</span>
        </div>
      )}

      {booking.status !== "CANCELLED" && booking.status !== "COMPLETED" && (
        <div className="mt-6 space-y-4">
          <div>
            <label className="flex items-center gap-2 text-xs text-[#a19d94] mb-1.5">
              <Calendar className="h-3.5 w-3.5 text-[#c9a45c]" />
              Reprogramar a otra fecha
            </label>
            <input
              type="date"
              value={newDate}
              min={new Date().toISOString().slice(0, 10)}
              onChange={(e) => loadSlots(e.target.value)}
              className="input-dark rounded-md px-3 py-2 text-sm w-full"
            />
          </div>

          {slots.length > 0 && (
            <div className="grid grid-cols-4 gap-2">
              {slots.map((s) => (
                <button
                  key={s.startsAt}
                  type="button"
                  onClick={() => setSelectedSlot(s.startsAt)}
                  className={`py-2 rounded-md text-xs border ${
                    selectedSlot === s.startsAt
                      ? "bg-[#c9a45c] text-[#09090b] border-[#c9a45c] font-semibold"
                      : "bg-[#111115] border-white/10"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-3 pt-2">
            <button
              type="button"
              disabled={busy || !selectedSlot}
              onClick={handleReschedule}
              className="btn-gold px-4 py-2.5 rounded-md text-sm"
            >
              Confirmar nuevo horario
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleCancel}
              className="px-4 py-2.5 rounded-md text-sm border border-red-500/40 text-red-300 hover:bg-red-500/10"
            >
              Cancelar cita
            </button>
          </div>
        </div>
      )}

      <div className="mt-6 pt-4 border-t border-white/[0.08]">
        <Link href={`/b/${slug}`} className="text-xs text-[#c9a45c] hover:underline">
          ← Volver a la barbería
        </Link>
      </div>
    </div>
  );
}
