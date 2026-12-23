"use client";
import { useEffect, useState, useRef } from "react";
type Campaign = {
  id: string;
  title: string;
  channel: string;
  segment: string;
  mode: "sandbox" | "live";
  sendAfter: string;
  cancelledAt: string | null;
  recipients: number;
  accepted: number;
  sandbox: number;
  pending: number;
  failed: number;
  uncertain: number;
  retrying: number;
  dispatching: number;
  skipped: number;
};
type Overview = {
  referral: { discount_percent: number; claimed: number; rewarded: number };
  clients: { id: string; name: string }[];
  campaigns: Campaign[];
  segments: { segment: string; channel: string; count: number }[];
  mode: string;
  campaignsEnabled: boolean;
};
const segmentLabels: Record<string, string> = {
  ALL: "Todos los inscritos",
  INACTIVE: "Sin actividad 30 días",
  VIP: "Nivel VIP",
  NEW: "Nuevos (30 días)",
  NEAR_REWARD: "Cerca de una recompensa",
  BIRTHDAY: "Cumpleaños en fecha programada",
  RECOVERY: "Recuperación de clientes",
  EXPIRING: "Puntos por vencer (7 días)",
};
export function LoyaltyGrowthPanel() {
  const [data, setData] = useState<Overview | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [discount, setDiscount] = useState(0),
    [clientId, setClient] = useState(""),
    [name, setName] = useState(""),
    [percent, setPercent] = useState(10),
    [days, setDays] = useState(30);
  const [channel, setChannel] = useState("EMAIL"),
    [segment, setSegment] = useState("ALL"),
    [title, setTitle] = useState(""),
    [body, setBody] = useState(""),
    [sendAfter, setSendAfter] = useState("");
  const pending = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => {
    let active = true;
    fetch("/api/marketing/loyalty/growth")
      .then(async (r) => {
        if (!r.ok) throw Error();
        const v = await r.json();
        if (active) {
          setData(v);
          setDiscount(v.referral.discount_percent);
        }
      })
      .catch(() => {
        if (active) setError("No se pudo cargar fidelización avanzada.");
      });
    return () => {
      active = false;
    };
  }, []);
  async function submit(payload: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    const key = JSON.stringify(payload);
    if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
    try {
      const r = await fetch("/api/marketing/loyalty/growth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, requestId: pending.current.id }),
      });
      const v = await r.json();
      if (r.status < 500) pending.current = null;
      if (!r.ok) throw Error(v.error);
      setData(v);
      setError("Operación registrada.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error de conexión");
    } finally {
      setBusy(false);
    }
  }
  const [preview, setPreview] = useState<{ key: string; count: number } | null>(null);
  const [previewError, setPreviewError] = useState("");
  const previewKey = JSON.stringify({ channel, segment, sendAfter });
  useEffect(() => {
    if (!data?.campaignsEnabled) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setPreviewError("");
      fetch("/api/marketing/loyalty/growth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          action: "preview",
          channel,
          segment,
          sendAfter: sendAfter ? new Date(sendAfter).toISOString() : null,
        }),
      })
        .then(async (r) => {
          const v = await r.json();
          if (!r.ok) throw Error(v.error);
          if (!controller.signal.aborted) setPreview({ key: previewKey, count: v.count });
        })
        .catch((e) => {
          if (!controller.signal.aborted) {
            setPreview(null);
            setPreviewError(e.message);
          }
        });
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [channel, segment, sendAfter, previewKey, data]);
  const count = preview?.key === previewKey ? preview.count : null;
  const [calendarDay, setCalendarDay] = useState(new Date().toLocaleDateString("en-CA"));
  const dayStart = new Date(calendarDay + "T00:00:00");
  const dates = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(dayStart);
    d.setDate(d.getDate() + i);
    return d;
  });
  async function refresh() {
    try {
      const r = await fetch("/api/marketing/loyalty/growth", { cache: "no-store" });
      if (!r.ok) throw Error();
      setData(await r.json());
    } catch {
      setError("No fue posible actualizar las estadísticas.");
    }
  }
  return (
    <section className="surface-card rounded-xl p-6 space-y-5">
      <h2 className="font-serif text-2xl font-semibold">Referidos, cupones y campañas</h2>
      {error && (
        <p role="status" className="text-[#dfbe7a] text-sm">
          {error}
        </p>
      )}
      {data && (
        <>
          <form
            className="space-y-3 border-b border-white/10 pb-4"
            onSubmit={(e) => {
              e.preventDefault();
              void submit({ action: "referrals", discount });
            }}
          >
            <h3 className="font-semibold">Referidos</h3>
            <p className="text-sm text-[#a19d94]">
              {data.referral.claimed} registrados · {data.referral.rewarded} premiados. El cupón se
              emite después de 14 días de la primera compra elegible sin devolución.
            </p>
            <label className="block text-sm">
              Descuento para quien refiere (0 desactiva)
              <input
                className="input-dark rounded p-2 w-full"
                type="number"
                min={0}
                max={50}
                value={discount}
                onChange={(e) => setDiscount(Number(e.target.value))}
              />
            </label>
            <button className="btn-gold rounded px-3 py-2 text-sm" disabled={busy}>
              Guardar regla
            </button>
          </form>
          <form
            className="grid gap-3 sm:grid-cols-2 border-b border-white/10 pb-4"
            onSubmit={(e) => {
              e.preventDefault();
              void submit({ action: "coupon", clientId, name, discountPercent: percent, days });
            }}
          >
            <h3 className="sm:col-span-2 font-semibold">Cupón personalizado</h3>
            <label className="text-sm">
              Cliente inscrito y verificado
              <select
                required
                className="input-dark rounded p-2 w-full"
                value={clientId}
                onChange={(e) => setClient(e.target.value)}
              >
                <option value="">Seleccionar</option>
                {data.clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              Nombre
              <input
                required
                maxLength={100}
                minLength={2}
                className="input-dark rounded p-2 w-full"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="text-sm">
              Descuento (%)
              <input
                required
                type="number"
                min={1}
                max={50}
                className="input-dark rounded p-2 w-full"
                value={percent}
                onChange={(e) => setPercent(Number(e.target.value))}
              />
            </label>
            <label className="text-sm">
              Vigencia (días)
              <input
                required
                type="number"
                min={1}
                max={90}
                className="input-dark rounded p-2 w-full"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              />
            </label>
            <button
              disabled={busy || !clientId}
              className="btn-gold rounded px-3 py-2 text-sm sm:col-span-2"
            >
              Asignar cupón
            </button>
          </form>
          <form
            className="grid gap-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              void submit({
                action: "campaign",
                channel,
                segment,
                title,
                body,
                sendAfter: sendAfter ? new Date(sendAfter).toISOString() : null,
              });
            }}
          >
            <h3 className="sm:col-span-2 font-semibold">
              {!data.campaignsEnabled ? "Campañas no disponibles en tu plan" : "Crear campaña"} ·{" "}
              {data.mode === "live" ? "Envío habilitado" : "Modo de prueba"}
            </h3>
            <label className="text-sm">
              Canal
              <select
                value={channel}
                onChange={(e) => {
                  setChannel(e.target.value);
                  setPreview(null);
                  setPreviewError("");
                }}
                className="input-dark rounded p-2 w-full"
              >
                <option value="EMAIL">Correo</option>
                <option value="PUSH">Push</option>
              </select>
            </label>
            <label className="text-sm">
              Segmento
              <select
                value={segment}
                onChange={(e) => {
                  setSegment(e.target.value);
                  setPreview(null);
                  setPreviewError("");
                }}
                className="input-dark rounded p-2 w-full"
              >
                {Object.entries(segmentLabels).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-xs text-[#a19d94] sm:col-span-2">
              {!data.campaignsEnabled
                ? "Campañas desactivadas por el plan."
                : count === null
                  ? previewError || "Calculando audiencia…"
                  : `${count} destinatarios estimados.`}{" "}
              Máximo 50 por campaña y una por canal cada 24 horas.
            </p>
            <label className="text-sm sm:col-span-2">
              Título
              <input
                required
                minLength={2}
                maxLength={100}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="input-dark rounded p-2 w-full"
              />
            </label>
            <label className="text-sm sm:col-span-2">
              Mensaje
              <textarea
                required
                minLength={2}
                maxLength={500}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                className="input-dark rounded p-2 w-full"
                rows={3}
              />
            </label>
            <label className="text-sm sm:col-span-2">
              Programar a partir de (opcional)
              <input
                type="datetime-local"
                value={sendAfter}
                onChange={(e) => {
                  setSendAfter(e.target.value);
                  setPreview(null);
                  setPreviewError("");
                }}
                className="input-dark rounded p-2 w-full"
              />
              <span className="text-xs text-[#a19d94]">
                Hora local de este dispositivo. Envíos reales entre 09:00 y 20:00 de la barbería,
                sujetos a ejecución del programador.
              </span>
            </label>
            <button
              disabled={
                !data.campaignsEnabled || busy || count === null || count === 0 || count > 50
              }
              className="btn-gold rounded px-3 py-2 text-sm sm:col-span-2"
            >
              Programar campaña
            </button>
          </form>
          {data.campaigns.length > 0 && (
            <div className="space-y-2">
              <div className="flex justify-between items-center">
                <h3 className="font-semibold">Calendario e historial de campañas</h3>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void refresh()}
                  className="btn-ghost rounded px-2 py-1 text-xs"
                >
                  Actualizar
                </button>
              </div>
              <label className="text-xs">
                Semana a partir de{" "}
                <input
                  type="date"
                  className="input-dark rounded p-2"
                  value={calendarDay}
                  onChange={(e) => setCalendarDay(e.target.value)}
                  required
                />
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                {dates.map((d, i) => (
                  <div key={i} className="border border-white/10 rounded p-2 min-w-0">
                    <p className="text-xs font-semibold">
                      {Number.isNaN(d.getTime())
                        ? "—"
                        : d.toLocaleDateString("es-MX", {
                            weekday: "short",
                            day: "numeric",
                            month: "short",
                          })}
                    </p>
                    {data.campaigns
                      .filter((c) => new Date(c.sendAfter).toDateString() === d.toDateString())
                      .map((c) => (
                        <p key={c.id} className="text-xs break-words mt-1">
                          {new Date(c.sendAfter).toLocaleTimeString("es-MX", {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}{" "}
                          · {c.title}
                          {c.mode === "sandbox" ? " (prueba)" : ""}
                          {c.cancelledAt ? " (cancelada)" : ""}
                        </p>
                      ))}
                  </div>
                ))}
              </div>
              {data.campaigns.map((c) => (
                <div key={c.id} className="border border-white/10 p-3 rounded text-sm space-y-1">
                  <p className="font-semibold">
                    {c.title} · {c.channel} ·{" "}
                    {c.mode === "sandbox" ? "Modo de prueba" : "Envío real"} ·{" "}
                    {new Date(c.sendAfter).toLocaleString("es-MX")}
                  </p>
                  <p className="text-xs text-[#a19d94]">
                    {c.recipients} destinatarios · {c.accepted} aceptados por proveedor ·{" "}
                    {c.sandbox} de prueba · {c.pending} pendientes · {c.retrying} en reintento
                    (incluidos en pendientes) · {c.dispatching} procesando · {c.failed} fallidos ·{" "}
                    {c.uncertain} inciertos · {c.skipped} omitidos
                  </p>
                  {!c.cancelledAt && (c.pending > 0 || c.dispatching > 0) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void submit({ action: "cancel", id: c.id })}
                      className="btn-ghost rounded px-2 py-1"
                    >
                      Cancelar pendientes
                    </button>
                  )}
                  {c.cancelledAt && <p>Cancelada</p>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
