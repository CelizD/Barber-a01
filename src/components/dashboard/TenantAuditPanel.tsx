"use client";

import { TENANT_PERMISSIONS, type TenantPermission } from "@/lib/security/tenant-permissions";
import { useEffect, useState } from "react";

interface Entry {
  id: string;
  actorName: string | null;
  actorId: string | null;
  actorRole: string | null;
  entityId: string | null;
  changes: { before: TenantPermission[]; after: TenantPermission[] } | null;
  action: string;
  entityType: string;
  createdAt: string;
}

export function TenantAuditPanel() {
  const [logs, setLogs] = useState<Entry[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [revision, setRevision] = useState(0);
  const [action, setAction] = useState("");
  const [actor, setActor] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [applied, setApplied] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(applied);
    if (cursor) params.set("cursor", cursor);
    fetch("/api/tenant/audit-logs?" + params.toString(), { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("No se pudo consultar");
        const data = await response.json();
        setLogs(data.logs);
        setNextCursor(data.nextCursor);
        setStatus("ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("error");
      });
    return () => controller.abort();
  }, [revision, cursor, applied]);
  return (
    <section className="surface-card rounded-xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Registro de actividad</h2>
          <p className="text-sm text-[#a19d94]">Eventos registrados de tu barbería. Hasta 100 por página.</p>
        </div>
        <button type="button" className="btn-ghost px-4 py-2 rounded-lg" onClick={() => {
          setStatus("loading");
          setRevision(v => v + 1);
        }}>Actualizar</button>
      </div>
      <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={event => {
        event.preventDefault();
        const params = new URLSearchParams();
        if (action.trim()) params.set("action", action.trim().toUpperCase());
        if (actor.trim()) params.set("actor", actor.trim());
        if (from) params.set("from", new Date(from + "T00:00:00").toISOString());
        if (to) { const end = new Date(to + "T00:00:00"); end.setDate(end.getDate() + 1); params.set("to", end.toISOString()); }
        setStatus("loading"); setCursor(null); setApplied(params.toString()); setRevision(v => v + 1);
      }}>
        <label className="text-xs">Acción<input className="input-dark block rounded px-2 py-2" placeholder="EMPLOYEE_PERMISSIONS_UPDATED" value={action} onChange={e => setAction(e.target.value)} /></label>
        <label className="text-xs">Desde<input type="date" className="input-dark block rounded px-2 py-2" value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label className="text-xs">Hasta<input type="date" className="input-dark block rounded px-2 py-2" value={to} onChange={e => setTo(e.target.value)} /></label>
        {actor && <button type="button" onClick={() => setActor("")} className="btn-ghost px-2 py-2 text-xs">Quitar responsable</button>}
        <button className="btn-gold px-4 py-2 rounded text-sm" type="submit">Filtrar</button>
      </form>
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
                <td className="p-3">{log.actorId ? <button type="button" className="underline text-left" title="Filtrar por responsable" onClick={() => { setActor(log.actorId!); const params = new URLSearchParams(applied); params.set("actor", log.actorId!); setApplied(params.toString()); setCursor(null); setStatus("loading"); setRevision(v => v + 1); }}>{log.actorName}</button> : "Sistema / operador externo"}{log.actorRole && <div className="text-xs text-[#a19d94]">{log.actorRole}</div>}</td>
                <td className="p-3">{log.action.replaceAll("_", " ")}{log.changes && <div className="text-xs text-[#a19d94] mt-1">Antes: {log.changes.before.map(p => TENANT_PERMISSIONS[p]).join(", ") || "Ninguno"}<br />Después: {log.changes.after.map(p => TENANT_PERMISSIONS[p]).join(", ") || "Ninguno"}</div>}</td>
                <td className="p-3">{log.entityType}{log.entityId && <div className="text-xs text-[#a19d94] max-w-[12rem] break-all">{log.entityId}</div>}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex gap-2 mt-4">
        {cursor && <button type="button" className="btn-ghost px-3 py-2 rounded" onClick={() => { setStatus("loading"); setCursor(null); }}>Primera página</button>}
        {nextCursor && status === "ready" && <button type="button" className="btn-ghost px-3 py-2 rounded" onClick={() => { setStatus("loading"); setCursor(nextCursor); }}>Siguiente página</button>}
      </div>
    </section>
  );
}
