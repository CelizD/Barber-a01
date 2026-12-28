"use client";

import { useState } from "react";
import Link from "next/link";
import { BellRing, ExternalLink, QrCode, RefreshCw } from "lucide-react";
import type { WalkInEntryItem } from "@/modules/walkin/service";

interface Props {
  tenantSlug: string;
  initialQueue: {
    entries: WalkInEntryItem[];
    waitingCount: number;
    estimatedNextWaitMinutes: number;
    walkInUrl: string;
    qrDataUrl: string;
  };
}

export function WalkInPanel({ tenantSlug, initialQueue }: Props) {
  const [queue, setQueue] = useState(initialQueue);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function refresh() {
    const res = await fetch("/api/walkin");
    if (res.ok) {
      const data = await res.json();
      setQueue(data);
    }
  }

  async function handleCallNext() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/walkin/call-next", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error ?? "No hay clientes esperando");
        return;
      }
      setFeedback(
        `Turno ${data.entry.ticketCode} llamado y asignado a ${data.assignedBarberName}. ${data.whatsappSent ? "Aviso enviado por WhatsApp." : "Avisa al cliente en persona."}`,
      );
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleStatus(id: string, status: "IN_CHAIR" | "COMPLETED" | "NO_SHOW") {
    const res = await fetch(`/api/walkin/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      setFeedback(`Turno actualizado a ${status}.`);
      await refresh();
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="surface-card rounded-lg px-5 py-3">
            <span className="text-xs text-[#a19d94]">Esperando: </span>
            <strong className="text-lg text-[#c9a45c]">{queue.waitingCount}</strong>
          </div>
          <div className="surface-card rounded-lg px-5 py-3">
            <span className="text-xs text-[#a19d94]">Espera estimada: </span>
            <strong className="text-lg">~{queue.estimatedNextWaitMinutes} min</strong>
          </div>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={busy || queue.waitingCount === 0}
            onClick={handleCallNext}
            className="btn-gold px-5 py-2.5 rounded-md text-xs flex items-center gap-2"
          >
            <BellRing className="h-4 w-4" />
            Llamar siguiente (asignar barbero libre)
          </button>
          <button
            type="button"
            onClick={refresh}
            className="btn-ghost px-3 py-2.5 rounded-md text-xs flex items-center gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Actualizar
          </button>
        </div>
      </div>

      {feedback && (
        <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2 text-xs text-[#dfbe7a]">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-8 surface-card rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-white/[0.08]">
            <h2 className="font-serif text-xl font-semibold">Fila Activa en Recepción</h2>
          </div>
          {queue.entries.length === 0 ? (
            <p className="p-6 text-xs text-[#a19d94]">
              No hay clientes activos en la fila Walk-in. Comparte el QR de recepción para recibir
              clientes sin cita.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-[#a19d94] border-b border-white/[0.08]">
                  <tr>
                    <th className="py-3 px-4">Turno</th>
                    <th className="py-3 px-4">Cliente</th>
                    <th className="py-3 px-4">Servicio</th>
                    <th className="py-3 px-4">Barbero</th>
                    <th className="py-3 px-4">Estado</th>
                    <th className="py-3 px-4">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {queue.entries.map((e) => (
                    <tr key={e.id}>
                      <td className="py-3 px-4 font-mono font-semibold text-[#c9a45c]">
                        {e.ticketCode}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-[#f4f1ea]">{e.clientName}</div>
                        <div className="text-[#a19d94]">{e.clientPhone}</div>
                      </td>
                      <td className="py-3 px-4">{e.serviceName}</td>
                      <td className="py-3 px-4 text-[#a19d94]">
                        {e.assignedBarberName ?? e.preferredBarberName ?? "Primer libre"}
                      </td>
                      <td className="py-3 px-4">
                        <span className="px-2 py-0.5 rounded bg-white/[0.05] border border-white/10">
                          {e.status}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap gap-1.5">
                          {e.status === "CALLED" && (
                            <button
                              type="button"
                              onClick={() => handleStatus(e.id, "IN_CHAIR")}
                              className="btn-gold px-2.5 py-1 rounded text-xs"
                            >
                              En silla
                            </button>
                          )}
                          {(e.status === "CALLED" || e.status === "IN_CHAIR") && (
                            <button
                              type="button"
                              onClick={() => handleStatus(e.id, "COMPLETED")}
                              className="px-2.5 py-1 rounded text-xs bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                            >
                              Completar
                            </button>
                          )}
                          {e.status !== "COMPLETED" && (
                            <button
                              type="button"
                              onClick={() => handleStatus(e.id, "NO_SHOW")}
                              className="btn-ghost px-2 py-1 rounded text-xs text-amber-300"
                            >
                              No-Show
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Reception QR Card */}
        <aside className="lg:col-span-4 surface-card rounded-xl p-6 space-y-4 h-fit text-center">
          <div className="flex items-center justify-center gap-2 text-[#c9a45c]">
            <QrCode className="h-4 w-4" />
            <span className="text-xs uppercase tracking-[0.16em] font-semibold">
              QR de Recepción
            </span>
          </div>
          <p className="text-xs text-[#a19d94]">
            Coloca este QR en mostrador o pantalla para que clientes sin cita tomen turno desde su
            celular.
          </p>
          {queue.qrDataUrl && (
            <div className="inline-block rounded-xl p-3 bg-[#f4f1ea] border border-[#c9a45c]/40">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={queue.qrDataUrl} alt="QR Fila Virtual Walk-in" className="h-44 w-44" />
            </div>
          )}
          <Link
            href={`/b/${tenantSlug}/walkin`}
            className="btn-ghost w-full py-2 rounded-md text-xs flex items-center justify-center gap-1.5"
          >
            Abrir pantalla recepción
            <ExternalLink className="h-3.5 w-3.5" />
          </Link>
        </aside>
      </div>
    </div>
  );
}
