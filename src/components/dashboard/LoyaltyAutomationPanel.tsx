"use client";
import { useEffect, useState } from "react";
import type { AutomationInput } from "@/modules/loyalty/automation";
type Overview = { settings: AutomationInput; statistics: Record<string, number | string> };
const labels: Record<string, string> = {
  enrolled: "Inscritos",
  opted_in: "Aceptan campañas",
  earned: "Puntos otorgados (30 días)",
  redeemed: "Puntos canjeados (30 días)",
  reversed: "Puntos ajustados (30 días)",
  expiring: "Puntos por vencer (7 días)",
  recovery: "Avisos de recuperación (30 días)",
  birthdays: "Cumpleaños premiados (30 días)",
};
export function LoyaltyAutomationPanel() {
  const [data, setData] = useState<Overview | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    fetch("/api/marketing/loyalty/automation")
      .then(async (r) => {
        if (!r.ok) throw Error();
        const v = await r.json();
        if (active) setData(v);
      })
      .catch(() => {
        if (active) setMessage("No se pudo cargar la automatización.");
      });
    return () => {
      active = false;
    };
  }, []);
  function change<K extends keyof AutomationInput>(key: K, value: AutomationInput[K]) {
    setData((d) => (d ? { ...d, settings: { ...d.settings, [key]: value } } : d));
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!data || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const r = await fetch("/api/marketing/loyalty/automation", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data.settings),
      });
      const v = await r.json();
      if (!r.ok) throw Error(v.error);
      setData(v);
      setMessage("Configuración guardada.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Error de conexión");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="surface-card rounded-xl p-6 space-y-4">
      <h2 className="font-serif text-2xl font-semibold">Fidelización automática</h2>
      <p className="text-sm text-[#a19d94]">
        Promociones de puntos en caja, cumpleaños y avisos dentro del monedero. Las campañas
        requieren aceptación del cliente.
      </p>
      {message && (
        <p role="status" className="text-sm text-[#dfbe7a]">
          {message}
        </p>
      )}
      {data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {Object.entries(labels).map(([key, label]) => (
              <div className="rounded-lg border border-white/10 p-3" key={key}>
                <p className="text-xs text-[#a19d94]">{label}</p>
                <p className="text-xl font-semibold tabular-nums">
                  {Number(data.statistics[key] ?? 0).toLocaleString("es-MX")}
                </p>
              </div>
            ))}
          </div>
          <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
            <label className="text-sm">
              Multiplicador de puntos
              <select
                className="input-dark w-full p-2 rounded"
                value={data.settings.promoMultiplier}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setData((d) =>
                    d
                      ? {
                          ...d,
                          settings: {
                            ...d.settings,
                            promoMultiplier: n,
                            ...(n === 1 ? { promoStart: null, promoEnd: null } : {}),
                          },
                        }
                      : d,
                  );
                }}
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? "Sin promoción" : n + "× puntos"}
                  </option>
                ))}
              </select>
            </label>
            {data.settings.promoMultiplier > 1 && (
              <>
                <label className="text-sm">
                  Desde (fecha local)
                  <input
                    type="date"
                    required
                    className="input-dark rounded w-full p-2"
                    value={data.settings.promoStart ?? ""}
                    onChange={(e) => change("promoStart", e.target.value || null)}
                  />
                </label>
                <label className="text-sm">
                  Hasta (fecha local)
                  <input
                    type="date"
                    required
                    className="input-dark rounded w-full p-2"
                    value={data.settings.promoEnd ?? ""}
                    onChange={(e) => change("promoEnd", e.target.value || null)}
                  />
                </label>
              </>
            )}
            <label className="text-sm">
              Puntos de cumpleaños (0 = desactivar)
              <input
                type="number"
                min={0}
                max={10000}
                required
                className="input-dark rounded w-full p-2"
                value={data.settings.birthdayPoints}
                onChange={(e) => change("birthdayPoints", Number(e.target.value))}
              />
            </label>
            <label className="text-sm">
              Días sin visita (0 o 14–365)
              <input
                type="number"
                min={0}
                max={365}
                required
                className="input-dark rounded w-full p-2"
                value={data.settings.recoveryDays}
                onChange={(e) => change("recoveryDays", Number(e.target.value))}
              />
            </label>
            <label className="text-sm">
              Anticipación de avisos de vencimiento (0–30 días)
              <input
                type="number"
                min={0}
                max={30}
                required
                className="input-dark rounded w-full p-2"
                value={data.settings.expiryNoticeDays}
                onChange={(e) => change("expiryNoticeDays", Number(e.target.value))}
              />
            </label>
            <button className="btn-gold rounded-lg px-4 py-2 self-end" disabled={busy}>
              {busy ? "Guardando…" : "Guardar automatización"}
            </button>
          </form>
        </>
      )}
    </section>
  );
}
