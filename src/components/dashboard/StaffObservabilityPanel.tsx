"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { RuntimeMetricsPanel } from "./RuntimeMetricsPanel";
import { useDashboardMobileNav } from "./DashboardShell";
import type { ContinuitySnapshot } from "@/lib/observability/continuity";
import type { RuntimeSnapshot } from "@/lib/observability/runtime";
import { Activity, AlertTriangle, CheckCircle2, RefreshCw } from "lucide-react";

interface ObservabilityPayload {
  scope: string;
  runtime: RuntimeSnapshot;
  continuity?: ContinuitySnapshot | null;
  metrics: {
    dbLatencyMs: number;
    openAlertsCount: number;
    webhooksProcessedCount: number;
    activeLockoutsCount: number;
    activeSessionsCount: number;
    churnRiskCount: number;
  };
  cronRuns: { id: string; job_key: string; status: string; started_at: string; finished_at: string | null; stale: boolean }[];
  churnRisks: { tenantId: string; tenantName: string; reason: string; deadline: string }[];
  recentWebhooks: { id: string; provider: string; eventType: string; eventId: string; processedAt: string }[];
  events: {
    id: string;
    category: string;
    severity: string;
    source: string;
    message: string;
    status: string;
    createdAt: string;
  }[];
}

export function StaffObservabilityPanel() {
  const { sessionScope } = useDashboardMobileNav();
  const [data, setData] = useState<ObservabilityPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/admin/observability", { cache: "no-store", signal: controller.signal });
      if (res.status === 401 || res.status === 403) {
        if (!controller.signal.aborted) { setData(null); setError("Sesión o permiso vencido."); }
        return;
      }
      if (!res.ok) throw new Error("Unavailable");
      const next: ObservabilityPayload = await res.json();
      if (controller.signal.aborted) return;
      if (sessionScope && next.scope !== sessionScope) {
        setData(null); setError("La sesión cambió. Vuelve a iniciar sesión.");
        return;
      }
      setData(next);
    } catch {
      if (!controller.signal.aborted) setError("No se pudo consultar el monitoreo. Reintenta.");
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false); }
    }
  }, [sessionScope]);

  useEffect(() => {
    void load();
    return () => { active.current?.abort(); active.current = null; };
  }, [load]);

  async function resolveEvent(id: string) {
    await fetch("/api/admin/observability", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, status: "RESOLVED" }),
    });
    await load();
  }

  return (
    <div className="space-y-8">
      <div className="pb-4 border-b border-white/[0.1] flex items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-[-0.025em] flex items-center gap-2">
            <Activity className="h-5 w-5 text-[#d4b06a]" />
            Observabilidad, Webhooks y Detección de Churn
          </h2>
          <p className="text-xs text-[#86868b] mt-1">
            Latencia en vivo de PostgreSQL, bloqueos de fuerza bruta, webhooks y barberías en riesgo.
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => load()}
          className="btn-ghost px-3.5 py-1.5 rounded-full text-xs flex items-center gap-1.5"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
          Actualizar
        </button>
      </div>

      {error && <p role="alert" className="text-sm text-red-300">{error} {data ? "Se muestra la captura anterior." : ""}</p>}
      {busy && !data && <p role="status" className="text-sm text-[#a19d94]">Consultando el estado del servidor…</p>}
      {data && (
        <>
          <RuntimeMetricsPanel snapshot={data.runtime} />
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Continuidad operativa</h3>
            {!data.continuity ? <p role="status" className="text-amber-300 text-xs">Sin evidencia disponible; no se puede confirmar la continuidad.</p> :
              <>
                <p className="text-xs">Estado: <span className={data.continuity.status === "CRITICAL" ? "text-red-300" : "text-amber-300"}>{data.continuity.status}</span> · {new Date(data.continuity.observedAt).toLocaleString("es-MX")}</p>
                {data.continuity.signals.length === 0 ? <p className="text-xs text-emerald-400">Sin señales pendientes en la captura.</p> :
                  <ul className="text-xs divide-y divide-white/[0.08]">
                    {data.continuity.signals.map(signal => <li key={signal.code + (signal.job ?? "")} className="py-2 flex justify-between gap-2">
                      <span>{signal.code}{signal.job ? " · " + signal.job : ""}</span>
                      <span className={signal.severity === "CRITICAL" ? "text-red-300" : "text-amber-300"}>{signal.severity} · {signal.count}</span>
                    </li>)}
                  </ul>}
              </>
            }
          </section>
          <div className="grid grid-cols-2 lg:grid-cols-6 border-y border-white/[0.1] divide-y lg:divide-y-0 lg:divide-x divide-white/[0.1] text-xs">
            <div className="py-4 lg:px-3 first:lg:pl-0">
              <p className="text-[#86868b]">Latencia DB</p>
              <p className="text-xl font-semibold text-emerald-400 tabular-nums mt-1">
                {data.metrics.dbLatencyMs} ms
              </p>
            </div>
            <div className="py-4 lg:px-3">
              <p className="text-[#86868b]">Alertas abiertas</p>
              <p className="text-xl font-semibold tabular-nums mt-1">
                {data.metrics.openAlertsCount}
              </p>
            </div>
            <div className="py-4 lg:px-3">
              <p className="text-[#86868b]">Webhooks proc.</p>
              <p className="text-xl font-semibold tabular-nums mt-1">
                {data.metrics.webhooksProcessedCount}
              </p>
            </div>
            <div className="py-4 lg:px-3">
              <p className="text-[#86868b]">Bloqueos de acceso</p>
              <p className="text-xl font-semibold text-amber-300 tabular-nums mt-1">
                {data.metrics.activeLockoutsCount}
              </p>
            </div>
            <div className="py-4 lg:px-3">
              <p className="text-[#86868b]">Sesiones activas</p>
              <p className="text-xl font-semibold tabular-nums mt-1">
                {data.metrics.activeSessionsCount}
              </p>
            </div>
            <div className="py-4 lg:px-3 last:lg:pr-0">
              <p className="text-[#86868b]">Riesgo Churn</p>
              <p className="text-xl font-semibold text-[#d4b06a] tabular-nums mt-1">
                {data.metrics.churnRiskCount}
              </p>
            </div>
          </div>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Trabajos programados · última ejecución</h3>
            <div className="border-y border-white/[0.1] divide-y divide-white/[0.08] text-xs">
              {data.cronRuns.length === 0 && <p className="py-3 text-[#86868b]">Sin ejecuciones registradas.</p>}
              {data.cronRuns.map((run) => (
                <div key={run.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-medium">{run.job_key}</p>
                    <p className="text-[#86868b]">{new Date(run.started_at).toLocaleString("es-MX")} · {run.id}</p>
                  </div>
                  <span className={run.stale || ["FAILED","DEGRADED","ABANDONED"].includes(run.status) ? "text-amber-300" : "text-[#86868b]"}>
                    {run.stale ? "Revisión manual requerida" : run.status}
                  </span>
                </div>
              ))}
            </div>
          </section>

          {/* Churn Risk Detector */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
              Retención: Barberías con riesgo de cancelación o fin de prueba
            </h3>
            <div className="border-y border-white/[0.1] divide-y divide-white/[0.08] text-xs">
              {data.churnRisks.length === 0 ? (
                <p className="py-5 text-[#86868b]">Sin barberías en riesgo de churn actualmente.</p>
              ) : (
                data.churnRisks.map((c) => (
                  <div key={c.tenantId} className="py-3 flex items-center justify-between gap-3">
                    <div>
                      <p className="font-medium text-[#f5f5f7]">{c.tenantName}</p>
                      <p className="text-[11px] text-amber-300">{c.reason}</p>
                    </div>
                    <span className="text-[11px] text-[#86868b] tabular-nums">
                      Límite: {new Date(c.deadline).toLocaleDateString("es-MX")}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Recent Webhooks */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Webhooks recientes (idempotencia verificada)</h3>
            <div className="border-y border-white/[0.1] divide-y divide-white/[0.08] text-xs">
              {data.recentWebhooks.length === 0 ? (
                <p className="py-5 text-[#86868b]">Aún no se han recibido webhooks de pago.</p>
              ) : (
                data.recentWebhooks.map((w) => (
                  <div key={w.id} className="py-3 flex items-center justify-between gap-3">
                    <span className="font-mono text-[11px] text-[#f5f5f7]">
                      [{w.provider}] {w.eventType} · {w.eventId}
                    </span>
                    <span className="text-[11px] text-[#86868b]">
                      {new Date(w.processedAt).toLocaleString("es-MX")}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* System Events Feed */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Registro de eventos y alertas de seguridad</h3>
            <div className="border-y border-white/[0.1] divide-y divide-white/[0.08] text-xs">
              {data.events.length === 0 ? (
                <p className="py-5 text-[#86868b] flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  Sin errores ni alertas pendientes.
                </p>
              ) : (
                data.events.map((ev) => (
                  <div key={ev.id} className="py-3 flex items-center justify-between gap-3">
                    <div>
                      <p className="font-medium text-[#f5f5f7]">
                        <span className="text-[#d4b06a] font-mono mr-2">[{ev.category}]</span>
                        {ev.message}
                      </p>
                      <p className="text-[11px] text-[#86868b]">
                        {ev.source} · {ev.severity} · {new Date(ev.createdAt).toLocaleString("es-MX")}
                      </p>
                    </div>
                    {ev.status !== "RESOLVED" ? (
                      <button
                        type="button"
                        onClick={() => resolveEvent(ev.id)}
                        className="btn-ghost px-3 py-1 rounded-full text-[11px]"
                      >
                        Resolver
                      </button>
                    ) : (
                      <span className="text-[11px] text-emerald-400">Resuelta</span>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
