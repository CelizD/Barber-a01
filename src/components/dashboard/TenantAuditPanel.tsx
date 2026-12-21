"use client";

import { useEffect, useState } from "react";

interface Entry {
  id: string;
  actorName: string | null;
  action: string;
  entityType: string;
  createdAt: string;
}

export function TenantAuditPanel() {
  const [logs, setLogs] = useState<Entry[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/tenant/audit-logs", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("No se pudo consultar");
        const data = await response.json();
        setLogs(data.logs);
        setStatus("ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("error");
      });
    return () => controller.abort();
  }, [revision]);
  return (
    <section className="surface-card rounded-xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Registro de actividad</h2>
          <p className="text-sm text-[#a19d94]">Últimos 100 eventos registrados de tu barbería.</p>
        </div>
        <button type="button" className="btn-ghost px-4 py-2 rounded-lg" onClick={() => {
          setStatus("loading");
          setRevision(v => v + 1);
        }}>Actualizar</button>
      </div>
      {status === "loading" && <p className="mt-5">Cargando actividad…</p>}
      {status === "error" && <p role="alert" className="mt-5 text-red-300">No fue posible consultar la actividad.</p>}
      {status === "ready" && (
        logs.length === 0 ? <p className="mt-5">Sin eventos registrados.</p> :
        <div className="mt-5 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-[#a19d94]"><tr>
              <th className="p-3">Fecha</th><th className="p-3">Responsable</th>
              <th className="p-3">Acción</th><th className="p-3">Módulo</th>
            </tr></thead>
            <tbody className="divide-y divide-white/10">
              {logs.map(log => <tr key={log.id}>
                <td className="p-3 whitespace-nowrap">{new Date(log.createdAt).toLocaleString("es-MX")}</td>
                <td className="p-3">{log.actorName ?? "Sistema / operador externo"}</td>
                <td className="p-3">{log.action.replaceAll("_", " ")}</td>
                <td className="p-3">{log.entityType}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
