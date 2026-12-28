"use client";

import { useState } from "react";
import { BellRing, RefreshCw } from "lucide-react";
import type { WaitlistRow } from "@/modules/waitlist/service";

const WINDOW_LABELS: Record<string, string> = {
  ANY: "Cualquiera",
  MORNING: "Mañana",
  AFTERNOON: "Tarde",
  EVENING: "Noche",
};

interface Props {
  initialEntries: WaitlistRow[];
}

export function WaitlistPanel({ initialEntries }: Props) {
  const [entries, setEntries] = useState(initialEntries);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function refresh() {
    const res = await fetch("/api/waitlist");
    if (res.ok) {
      const data = await res.json();
      setEntries(data.entries ?? []);
    }
  }

  async function handleStatus(entryId: string, status: "BOOKED" | "CANCELLED") {
    const res = await fetch("/api/waitlist", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entryId, status }),
    });
    if (res.ok) {
      setEntries((prev) => prev.map((e) => (e.id === entryId ? { ...e, status } : e)));
      setFeedback(`Registro marcado como ${status}.`);
    }
  }

  return (
    <section className="surface-card rounded-xl overflow-hidden">
      <div className="px-6 py-4 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-serif text-xl font-semibold flex items-center gap-2">
            <BellRing className="h-5 w-5 text-[#c9a45c]" />
            Lista de Espera Inteligente
          </h2>
          <p className="text-xs text-[#a19d94]">
            Al cancelarse una cita, el sistema avisa por correo a los clientes compatibles que lo
            dejaron. Contacta por teléfono a los demás.
          </p>
        </div>
        <button
          type="button"
          onClick={refresh}
          className="btn-ghost px-3 py-1.5 rounded text-xs flex items-center gap-1.5"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Actualizar
        </button>
      </div>

      {feedback && (
        <div className="mx-6 mt-4 rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2 text-xs text-[#dfbe7a]">
          {feedback}
        </div>
      )}

      {entries.length === 0 ? (
        <p className="p-6 text-xs text-[#a19d94]">
          No hay clientes anotados en la lista de espera todavía.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-[#a19d94] border-b border-white/[0.08]">
              <tr>
                <th className="py-3 px-4">Fecha / Franja</th>
                <th className="py-3 px-4">Cliente</th>
                <th className="py-3 px-4">Servicio & Barbero</th>
                <th className="py-3 px-4">Estado</th>
                <th className="py-3 px-4">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className="py-3 px-4">
                    <div className="font-medium text-[#f4f1ea]">{e.desiredDate}</div>
                    <div className="text-[#a19d94]">
                      {WINDOW_LABELS[e.preferredTimeWindow] ?? e.preferredTimeWindow}
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-[#f4f1ea]">{e.clientName}</div>
                    <div className="text-[#a19d94]">
                      {e.clientPhone} {e.clientEmail ? `· ${e.clientEmail}` : ""}
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    <div>{e.serviceName}</div>
                    <div className="text-[#a19d94]">{e.barberName ?? "Cualquier barbero"}</div>
                  </td>
                  <td className="py-3 px-4">
                    <span
                      className={`px-2 py-0.5 rounded border ${
                        e.status === "NOTIFIED"
                          ? "border-[#c9a45c]/40 bg-[#c9a45c]/15 text-[#dfbe7a]"
                          : e.status === "BOOKED"
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                            : "border-white/10 bg-white/[0.04]"
                      }`}
                    >
                      {e.status}
                    </span>
                  </td>
                  <td className="py-3 px-4">
                    {(e.status === "WAITING" || e.status === "NOTIFIED") && (
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleStatus(e.id, "BOOKED")}
                          className="btn-gold px-2.5 py-1 rounded text-xs"
                        >
                          Reservado
                        </button>
                        <button
                          type="button"
                          onClick={() => handleStatus(e.id, "CANCELLED")}
                          className="btn-ghost px-2.5 py-1 rounded text-xs"
                        >
                          Cancelar
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
