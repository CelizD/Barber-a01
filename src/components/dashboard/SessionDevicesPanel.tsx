"use client";

import { useCallback, useEffect, useState } from "react";
import { Monitor, RefreshCw, ShieldCheck, LogOut } from "lucide-react";

type Device = {
  id: string; kind: "PRIMARY" | "SUPPORT" | "LEGACY"; current: boolean;
  status: "active" | "expired" | "revoked"; userAgent: string | null; ipAddress: string | null;
  createdAt: string; lastSeenAt: string; expiresAt: string; recognized: boolean; canForgetDevice: boolean;
};
const eventLabels: Record<string, string> = {
  AUTH_DEVICE_NEW: "Inicio desde un dispositivo nuevo",
  AUTH_DEVICE_RECOGNIZED: "Inicio desde un dispositivo reconocido",
  AUTH_PROOF_REJECTED: "Se rechazó un acceso sin la comprobación del dispositivo",
  AUTH_LOGIN_THROTTLED: "Se limitaron intentos de inicio de sesión",
  AUTH_MFA_THROTTLED: "Se limitaron intentos de verificación 2FA",
  AUTH_DEVICE_FORGOTTEN: "Se olvidó un dispositivo",
  AUTH_PASSWORD_CHANGED: "Se cambió la contraseña",
  AUTH_PASSWORD_RESET: "Se restableció la contraseña por correo",
  AUTH_SESSIONS_REVOKED: "Se revocaron accesos",
  AUTH_LOGOUT: "Se cerró sesión",
};
type SecurityEvent = { id: string; action: string; createdAt: string };
const labels = { active: "Activa", expired: "Vencida", revoked: "Revocada" };
const format = (value: string) => new Date(value).toLocaleString("es-MX");

export function SessionDevicesPanel() {
  const [sessions, setSessions] = useState<Device[]>([]);
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState<Device | "others" | null>(null);
  const [forget, setForget] = useState<Device | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy(true); setError("");
    try {
      const [response, security] = await Promise.all([fetch("/api/auth/sessions", { cache: "no-store", signal }), fetch("/api/auth/security", { cache: "no-store", signal })]);
      if (!response.ok) throw Error(response.status === 401 ? "Tu sesión ya no está activa." : "No se pudo consultar el historial.");
      const data = await response.json();
      if (!security.ok) throw Error("No se pudo consultar la actividad de seguridad.");
      const activity = await security.json();
      if (!signal?.aborted) { setSessions(data.sessions); setEvents(activity.events); }
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "No se pudo consultar.");
    } finally { if (!signal?.aborted) setBusy(false); }
  }, []);

  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, [load]);

  async function revoke() {
    if (!confirm || busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await fetch("/api/auth/sessions", {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(confirm === "others" ? { mode: "all_others" } : { mode: "single", id: confirm.id }),
      });
      const data = await result.json();
      if (!result.ok) throw Error(data.error ?? "No se pudo cerrar la sesión.");
      setConfirm(null);
      if (data.currentRevoked) { window.location.replace("/login?reason=session-ended"); return; }
      setMessage(data.revokedCount ? "Acceso revocado." : "No había accesos pendientes de revocar.");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "No se confirmó la revocación. Actualiza."); }
    finally { setBusy(false); }
  }

  async function forgetDevice() {
    if (!forget || busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/auth/security", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: forget.id }) });
      const data = await response.json();
      if (!response.ok) throw Error(data.error ?? "No se pudo olvidar el dispositivo.");
      setForget(null);
      setMessage("Dispositivo olvidado. Su próximo inicio de sesión se registrará como nuevo.");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Error al olvidar el dispositivo."); }
    finally { setBusy(false); }
  }

  return <section className="space-y-4" aria-label="Historial de dispositivos">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="flex items-start gap-2 text-sm text-[#b6b6bf]"><ShieldCheck aria-hidden="true" className="size-5 shrink-0 text-[#e9c782]" />Una sesión ordinaria activa por cuenta. Iniciar sesión en otro dispositivo cierra la anterior.</p>
      <button type="button" disabled={busy} onClick={() => void load()} className="btn-ghost flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm"><RefreshCw aria-hidden="true" className="size-4" /> Actualizar</button>
    </div>
    {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    {message && <p role="status" className="text-sm text-emerald-300">{message}</p>}
    {busy && <p role="status" className="text-sm text-[#b6b6bf]">Consultando sesiones…</p>}
    {!busy && !error && sessions.length === 0 && <p className="text-sm">No hay sesiones registradas.</p>}
    <ul className="space-y-2">
      {sessions.map(device => <li key={device.id} className="surface-card rounded-xl p-3 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Monitor aria-hidden="true" className="size-4 text-[#e9c782]" />
              <strong className="text-sm">{device.current ? "Este dispositivo" : device.kind === "SUPPORT" ? "Acceso asistido" : device.kind === "LEGACY" ? "Sesión anterior" : "Otro dispositivo"}</strong>
              <span className={device.status === "active" ? "text-xs text-emerald-300" : "text-xs text-[#b6b6bf]"}>{labels[device.status]}</span>
            </div>
            {device.kind === "PRIMARY" && device.canForgetDevice && <p className="text-xs text-[#b6b6bf]">{device.recognized ? "Reconocido al iniciar" : "Nuevo al iniciar"}</p>}
            {device.userAgent && <p className="mt-1 break-all text-xs text-[#b6b6bf]">{device.userAgent}</p>}
            {device.ipAddress && <p className="break-all text-xs text-[#b6b6bf]">IP declarada: {device.ipAddress}</p>}
            <p className="mt-1 text-xs text-[#b6b6bf]">Inicio: {format(device.createdAt)} · Última actividad: {format(device.lastSeenAt)}</p>
            <p className="text-xs text-[#b6b6bf]">Vence: {format(device.expiresAt)}</p>
          </div>
          <div className="flex flex-wrap gap-1">
          {device.canForgetDevice && <button type="button" disabled={busy} onClick={() => { setConfirm(null); setForget(device); }} className="btn-ghost min-h-10 rounded-lg px-3 text-xs">Olvidar dispositivo</button>}
          {device.status === "active" && <button type="button" disabled={busy} onClick={() => { setForget(null); setConfirm(device); }} className="btn-ghost min-h-10 rounded-lg px-3 text-xs text-red-300">{device.current ? "Cerrar esta sesión" : "Revocar acceso"}</button>}
          </div>
        </div>
      </li>)}
    </ul>
    {sessions.some(s => s.status === "active" && !s.current) && <button type="button" disabled={busy} onClick={() => { setForget(null); setConfirm("others"); }} className="btn-ghost flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm text-red-300"><LogOut aria-hidden="true" className="size-4" /> Cerrar otros accesos</button>}
    {confirm && <div role="group" aria-label="Confirmar revocación" className="rounded-xl border border-red-400/30 bg-red-500/10 p-4">
      <p className="text-sm">{confirm === "others" ? "¿Cerrar todos los demás accesos?" : confirm.current ? "¿Cerrar la sesión actual?" : "¿Revocar este acceso?"}</p>
      <div className="mt-3 flex flex-wrap gap-2"><button type="button" disabled={busy} onClick={() => void revoke()} className="rounded-lg bg-red-600 px-4 py-2 text-sm text-white">Confirmar</button><button type="button" disabled={busy} onClick={() => setConfirm(null)} className="btn-ghost rounded-lg px-4 py-2 text-sm">Cancelar</button></div>
    </div>}
    {forget && <div role="group" aria-label="Confirmar olvidar dispositivo" className="rounded-xl border border-white/15 p-4">
      <p className="text-sm">¿Olvidar este navegador? No cierra la sesión actual ni altera los requisitos de acceso.</p>
      <div className="mt-3 flex gap-2"><button type="button" onClick={() => void forgetDevice()} disabled={busy} className="btn-gold rounded-lg px-4 py-2 text-sm">Olvidar</button><button type="button" onClick={() => setForget(null)} disabled={busy} className="btn-ghost rounded-lg px-4 py-2 text-sm">Cancelar</button></div>
    </div>}
    <section className="space-y-2 border-t border-white/10 pt-4" aria-label="Actividad de seguridad">
      <h3 className="font-semibold">Actividad de seguridad</h3>
      <p className="text-xs text-[#b6b6bf]">Los dispositivos reconocidos no omiten contraseña ni verificación 2FA.</p>
      {!busy && !error && events.length === 0 && <p className="text-sm">No hay eventos recientes.</p>}
      <ul className="space-y-2">{events.map(event => <li key={event.id} className="rounded-lg border border-white/10 p-3">
        <p className={["AUTH_PROOF_REJECTED","AUTH_LOGIN_THROTTLED","AUTH_MFA_THROTTLED"].includes(event.action) ? "text-sm text-amber-300" : "text-sm"}>{eventLabels[event.action] ?? "Actividad de seguridad"}</p>
        <p className="text-xs text-[#b6b6bf]">{format(event.createdAt)}</p>
      </li>)}</ul>
    </section>
  </section>;
}
