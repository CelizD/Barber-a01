"use client";

import { Activity, AlertTriangle } from "lucide-react";
import type { RuntimeSnapshot } from "@/lib/observability/runtime";

const format = (value: number | null, unit = "") => value === null ? "—" : value.toLocaleString("es-MX", { maximumFractionDigits: 2 }) + unit;
const failureNames = {
  AUDIT_WRITE_FAILED: "Escritura de auditoría fallida",
  NOTIFICATION_PROVIDER_FAILED: "Proveedor de notificaciones",
  DB_IDLE_CLIENT_ERROR: "Conexión PostgreSQL inactiva",
  SHARED_METRICS_FLUSH_FAILED: "Agregación compartida no confirmada",
  RESEND_REQUEST_FAILED: "Solicitud de correo Resend fallida",
} as const;

export function RuntimeMetricsPanel({ snapshot }: { snapshot: RuntimeSnapshot }) {
  const { totals, process: runtime, pool, alerts, lastHealth, capturedAt, coveredOperations, internalFailures } = snapshot;
  const rows = snapshot.routes.filter(route => route.requests > 0);
  const probes = rows.find(route => route.operation === "GET /api/health");
  const failures = internalFailures.filter(item => item.count > 0);
  return <section className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold"><Activity className="size-4 text-[#d4b06a]" /> Rendimiento del servidor</h3>
        <p className="text-xs text-[#a19d94] mt-1">Una instancia · últimas {snapshot.windowMinutes} ventanas de un minuto · {coveredOperations} operaciones instrumentadas</p>
      </div>
      <span className="text-xs text-[#a19d94]">Captura: {new Date(capturedAt).toLocaleString("es-MX")}</span>
    </div>
    <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2">
      {[
        ["Solicitudes", format(totals.requests)],
        ["Errores 5xx", format(totals.error5xxPercent, "%")],
        ["Latencia p95 aprox.", format(totals.p95UpperMs, " ms")],
        ["Memoria RSS", format(runtime.rssMiB, " MiB")],
        ["CPU media por núcleo", format(runtime.cpuAveragePercent, "%")],
        ["Conexiones en espera", format(pool.waiting)],
      ].map(([label, value]) => <div key={label} className="rounded-lg border border-white/10 p-3">
        <p className="text-xs text-[#a19d94]">{label}</p><p className="text-lg font-semibold tabular-nums mt-1">{value}</p>
      </div>)}
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
      <div className="rounded-lg border border-white/10 p-3 space-y-1.5">
        <h4 className="font-medium">Recursos de la instancia</h4>
        <p className="text-[#a19d94]">Heap: {format(runtime.heapUsedMiB, " MiB")} / {format(runtime.heapTotalMiB, " MiB")}</p>
        <p className="text-[#a19d94]">CPU acumulada: {format(runtime.cpuUserMs + runtime.cpuSystemMs, " ms")} · Event loop ocupado: {format(runtime.eventLoopUtilizationPercent, "%")}</p>
        <p className="text-[#a19d94]">Pool: {pool.total} conexiones / {pool.max ?? "—"} máximo · {pool.idle} libres · {pool.waiting} esperando</p>
        <p className="text-[#a19d94]">Tiempo activo: {format(runtime.uptimeSeconds, " s")}</p>
      </div>
      <div className="rounded-lg border border-white/10 p-3 space-y-1.5">
        <h4 className="font-medium">Disponibilidad observada</h4>
        {lastHealth ? <>
          <p className={lastHealth.status === 200 ? "text-emerald-400" : "text-red-300"}>Última sonda HTTP {lastHealth.status} · {new Date(lastHealth.at).toLocaleString("es-MX")}</p>
          <p className="text-[#a19d94]">{probes ? `${probes.requests - probes.serverErrors - probes.clientErrors} / ${probes.requests} sondas exitosas en la ventana` : "Sin sondas recientes"}</p>
        </> : <p className="text-[#a19d94]">Aún no hay sondas registradas en esta instancia.</p>}
        <p className="text-[#a19d94]">No representa el SLA del servicio ni el estado en otras instancias.</p>
      </div>
    </div>
    {(alerts.length > 0 || failures.length > 0 || pool.waiting > 0) && <div className="rounded-lg border border-amber-400/25 bg-amber-400/5 p-3 space-y-2 text-xs">
      <h4 className="flex items-center gap-2 text-amber-300 font-semibold"><AlertTriangle className="size-4" /> Señales de revisión</h4>
      {alerts.map(alert => <p key={alert.operation + alert.rule}>{alert.operation}: {alert.rule === "HTTP_5XX_RATE" ? "errores 5xx" : "respuestas ≥ 1 segundo"} {alert.count}/{alert.requests}</p>)}
      {failures.map(f => <p key={f.code}>{failureNames[f.code]}: {f.count}</p>)}
      {pool.waiting > 0 && <p>Hay {pool.waiting} solicitudes esperando una conexión PostgreSQL.</p>}
    </div>}
    <div className="overflow-x-auto rounded-lg border border-white/10">
      <table className="w-full text-xs text-left">
        <thead className="text-[#a19d94] border-b border-white/10"><tr>{["Operación", "Req.", "4xx", "5xx", "p50 ≤", "p95 ≤", "p99 ≤", "Lentas"].map(label => <th key={label} className="p-3 whitespace-nowrap">{label}</th>)}</tr></thead>
        <tbody className="divide-y divide-white/10">
          {rows.map(route => <tr key={route.operation}>
            <th scope="row" className="p-3 font-mono font-normal whitespace-nowrap">{route.operation}</th>
            {[route.requests, route.clientErrors, route.serverErrors, format(route.p50UpperMs," ms"), format(route.p95UpperMs," ms"), format(route.p99UpperMs," ms"), route.slowRequests].map((v,i) => <td key={i} className="p-3 tabular-nums whitespace-nowrap">{v}</td>)}
          </tr>)}
          {rows.length === 0 && <tr><td colSpan={8} className="p-4 text-center text-[#a19d94]">Sin solicitudes en esta ventana.</td></tr>}
        </tbody>
      </table>
    </div>
    <p className="text-xs text-[#a19d94]">Percentiles estimados por intervalos. Alertas orientativas: al menos 20 muestras y ≥5% de 5xx o respuestas lentas. Logs suprimidos por límite: {snapshot.suppressedLogs}.</p>
  </section>;
}
