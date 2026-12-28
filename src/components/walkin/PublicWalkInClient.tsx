"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BellRing, CheckCircle2, Clock, RefreshCw, Users } from "lucide-react";

interface PublicQueueEntry {
  id: string;
  ticketCode: string;
  displayName: string;
  serviceName: string;
  assignedBarberName: string | null;
  status: string;
  estimatedWaitMinutes: number;
}

interface Props {
  tenantSlug: string;
  tenantName: string;
  services: { id: string; name: string; durationMinutes: number }[];
  barbers: { id: string; displayName: string }[];
  initialQueue: {
    waitingCount: number;
    estimatedNextWaitMinutes: number;
    entries: PublicQueueEntry[];
  };
}

export function PublicWalkInClient({
  tenantSlug,
  tenantName,
  services,
  barbers,
  initialQueue,
}: Props) {
  const [queue, setQueue] = useState(initialQueue);
  const [clientName, setClientName] = useState("");
  const [clientPhone, setClientPhone] = useState("");
  const [serviceId, setServiceId] = useState(services[0]?.id ?? "");
  const [preferredBarberId, setPreferredBarberId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ticket, setTicket] = useState<{
    ticketCode: string;
    estimatedWaitMinutes: number;
    positionInQueue: number;
    serviceName: string;
  } | null>(null);

  async function refreshBoard() {
    try {
      const res = await fetch(`/api/public/${tenantSlug}/walkin`);
      if (res.ok) {
        const data = await res.json();
        setQueue(data);
      }
    } catch {
      // ignore transient poll failures
    }
  }

  useEffect(() => {
    const id = setInterval(() => {
      void refreshBoard();
    }, 15_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantSlug]);

  async function handleJoin(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/public/${tenantSlug}/walkin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientName,
          clientPhone,
          serviceId,
          preferredBarberId: preferredBarberId || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "No fue posible anotarte en la fila");
        return;
      }
      setTicket(data);
      setClientName("");
      setClientPhone("");
      await refreshBoard();
    } finally {
      setSubmitting(false);
    }
  }

  const calledOrServing = queue.entries.filter(
    (e) => e.status === "CALLED" || e.status === "IN_CHAIR",
  );
  const waiting = queue.entries.filter((e) => e.status === "WAITING");

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
      {/* Live Reception Board */}
      <div className="lg:col-span-7 space-y-6">
        <div className="grid grid-cols-2 gap-4">
          <div className="surface-card rounded-xl p-5">
            <p className="text-xs text-[#a19d94] flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5 text-[#c9a45c]" />
              En fila de espera
            </p>
            <p className="font-serif text-4xl font-semibold mt-1">{queue.waitingCount}</p>
          </div>
          <div className="surface-card rounded-xl p-5">
            <p className="text-xs text-[#a19d94] flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 text-[#c9a45c]" />
              Espera estimada ahora
            </p>
            <p className="font-serif text-4xl font-semibold text-[#c9a45c] mt-1">
              ~{queue.estimatedNextWaitMinutes} min
            </p>
          </div>
        </div>

        {/* Called / Serving */}
        <section className="surface-card rounded-xl p-6 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-serif text-2xl font-semibold flex items-center gap-2">
              <BellRing className="h-5 w-5 text-[#c9a45c]" />
              Llamando / En Silla
            </h2>
            <button
              type="button"
              onClick={refreshBoard}
              className="btn-ghost px-2.5 py-1 rounded text-xs flex items-center gap-1"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Actualizar
            </button>
          </div>
          {calledOrServing.length === 0 ? (
            <p className="text-xs text-[#a19d94]">
              Barberos listos para atender al siguiente turno.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {calledOrServing.map((item) => (
                <div
                  key={item.id}
                  className={`rounded-lg p-4 border ${
                    item.status === "CALLED"
                      ? "bg-[#c9a45c]/15 border-[#c9a45c]"
                      : "bg-[#0d0d11] border-white/10"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-lg font-bold text-[#dfbe7a]">
                      {item.ticketCode}
                    </span>
                    <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded bg-white/10">
                      {item.status === "CALLED" ? "Pasar ahora" : "En silla"}
                    </span>
                  </div>
                  <p className="font-medium text-sm text-[#f4f1ea] mt-1">{item.displayName}</p>
                  <p className="text-xs text-[#a19d94] mt-0.5">
                    {item.assignedBarberName ? `Con ${item.assignedBarberName}` : item.serviceName}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Waiting List */}
        <section className="surface-card rounded-xl p-6 space-y-3">
          <h2 className="font-serif text-2xl font-semibold">Próximos en Fila</h2>
          {waiting.length === 0 ? (
            <p className="text-xs text-[#a19d94]">
              ¡No hay fila en este momento! Anótate para pasar de inmediato.
            </p>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {waiting.map((item, idx) => (
                <div key={item.id} className="py-3 flex items-center justify-between text-sm">
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-[#a19d94] w-5">#{idx + 1}</span>
                    <span className="font-mono font-semibold text-[#c9a45c]">
                      {item.ticketCode}
                    </span>
                    <span className="text-[#f4f1ea]">{item.displayName}</span>
                  </div>
                  <span className="text-xs text-[#a19d94]">~{item.estimatedWaitMinutes} min</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Self Check-in Form */}
      <aside className="lg:col-span-5">
        {ticket ? (
          <div className="surface-card rounded-xl p-8 space-y-4 border-[#c9a45c]/40">
            <div className="flex items-center gap-2 text-[#c9a45c]">
              <CheckCircle2 className="h-6 w-6" />
              <span className="text-xs uppercase tracking-[0.2em] font-semibold">
                Turno confirmado
              </span>
            </div>
            <p className="font-mono text-5xl font-bold text-[#f4f1ea]">{ticket.ticketCode}</p>
            <p className="text-sm text-[#a19d94]">
              Posición #{ticket.positionInQueue} en {tenantName} ·{" "}
              <strong className="text-[#dfbe7a]">~{ticket.estimatedWaitMinutes} min</strong> de
              espera estimada ({ticket.serviceName}).
            </p>
            <p className="text-xs text-[#a19d94]">
              Mantente cerca y atento a esta pantalla: aquí verás cuando te asignemos al siguiente
              barbero libre.
            </p>
            <button
              type="button"
              onClick={() => setTicket(null)}
              className="btn-ghost w-full py-2.5 rounded-md text-xs"
            >
              Registrar otra persona
            </button>
          </div>
        ) : (
          <form onSubmit={handleJoin} className="surface-card rounded-xl p-6 space-y-4 sticky top-24">
            <div>
              <p className="text-xs uppercase tracking-[0.18em] text-[#c9a45c] font-semibold">
                Check-in Walk-in (Sin Cita)
              </p>
              <h2 className="font-serif text-2xl font-semibold mt-1">Toma tu turno ahora</h2>
              <p className="text-xs text-[#a19d94] mt-1">
                Sin crear cuenta. Te asignamos al primer barbero libre; sigue tu turno en esta pantalla.
              </p>
            </div>

            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Tu nombre *</label>
              <input
                required
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder="Ej. Roberto Gómez"
                className="input-dark w-full rounded-md px-3.5 py-2.5 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs text-[#a19d94] mb-1">WhatsApp / Teléfono *</label>
              <input
                required
                value={clientPhone}
                onChange={(e) => setClientPhone(e.target.value)}
                placeholder="+52 55 1234 5678"
                className="input-dark w-full rounded-md px-3.5 py-2.5 text-sm"
              />
            </div>

            <div>
              <label htmlFor="walkin-service" className="block text-xs text-[#a19d94] mb-1">Servicio</label>
              <select
                id="walkin-service"
                value={serviceId}
                onChange={(e) => setServiceId(e.target.value)}
                className="input-dark w-full rounded-md px-3 py-2.5 text-sm"
              >
                {services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.durationMinutes} min)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="walkin-barber" className="block text-xs text-[#a19d94] mb-1">Preferencia de barbero</label>
              <select
                id="walkin-barber"
                value={preferredBarberId}
                onChange={(e) => setPreferredBarberId(e.target.value)}
                className="input-dark w-full rounded-md px-3 py-2.5 text-sm"
              >
                <option value="">Primer barbero libre (más rápido)</option>
                {barbers.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.displayName}
                  </option>
                ))}
              </select>
            </div>

            {error && (
              <div className="rounded-md bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs text-red-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="btn-gold w-full py-3 rounded-md text-sm"
            >
              {submitting ? "Generando turno..." : "Anotarme en la fila virtual"}
            </button>

            <p className="text-center text-xs text-[#a19d94]">
              ¿Prefieres agendar hora exacta?{" "}
              <Link href={`/b/${tenantSlug}`} className="text-[#c9a45c] hover:underline">
                Reservar con cita
              </Link>
            </p>
          </form>
        )}
      </aside>
    </div>
  );
}
