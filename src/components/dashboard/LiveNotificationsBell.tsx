"use client";
import { Bell, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSupportLiveResource } from "@/hooks/useSupportLiveResource";
import type { DashboardNotificationSnapshot } from "@/lib/notifications/dashboard";

const names: Record<string,string> = {
  BOOKING_CREATED:"Nueva cita",BOOKING_CANCELLED:"Cita cancelada",BOOKING_RESCHEDULED:"Cita reprogramada o reasignada",BOOKING_UPDATED:"Cita actualizada",
  AUTH_DEVICE_NEW:"Inicio de sesión desde navegador nuevo",AUTH_PROOF_REJECTED:"Acceso rechazado por comprobación de sesión",AUTH_LOGIN_THROTTLED:"Intentos de inicio de sesión limitados",
  AUTH_MFA_THROTTLED:"Intentos de verificación 2FA limitados",AUTH_PASSWORD_CHANGED:"Contraseña actualizada",ADMIN_2FA_SECRET_ROTATED:"Verificación 2FA actualizada"
};
export function LiveNotificationsBell({scope,staff}:{scope:string;staff:boolean}) {
  const endpoint=staff?"/api/admin/notifications":"/api/dashboard/notifications";
  const live = useSupportLiveResource<DashboardNotificationSnapshot>(endpoint,10000,false,scope);
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const dialog=useRef<HTMLDialogElement>(null);
  const button=useRef<HTMLButtonElement>(null);
  const events=live.data?.events ?? [];
  const unread=live.data?.unreadCount ?? 0;
  useEffect(()=>{
    const d=dialog.current;
    if(open && d && !d.open) d.showModal();
    return ()=>{if(d?.open)d.close();};
  },[open]);
  function close(){setOpen(false);button.current?.focus();}
  async function read(){
    if(busy || live.status!=="connected")return;
    const ids=events.filter(e=>!e.isRead).map(e=>e.id);
    if(!ids.length)return;
    setBusy(true);setError("");
    try {
      const r=await fetch(endpoint,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({scope,channel:"general",ids})});
      if(!r.ok)throw Error();
      live.refresh();
    } catch {setError("No se confirmó la lectura. Reintenta al recuperar la conexión.");}
    finally {setBusy(false);}
  }
  return <>
    <button ref={button} type="button" aria-label="Notificaciones" aria-expanded={open} onClick={()=>{setOpen(true);live.refresh();}} className="btn-ghost relative flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-3 text-xs">
      <Bell aria-hidden="true" className="size-5"/><span className="hidden xl:inline">Avisos</span>
      <span role="status" aria-live="polite" className={live.data?.urgentCount?"text-amber-300 font-semibold":"text-[#e9c782]"}>{unread>99?"99+":unread}</span>
    </button>
    <dialog ref={dialog} onCancel={e=>{e.preventDefault();close();}} onClose={()=>setOpen(false)} aria-labelledby="live-notifications-title" className="fixed inset-0 m-auto max-h-[85dvh] w-[min(92vw,520px)] max-w-none overflow-y-auto rounded-2xl border border-white/15 bg-[#111217] p-4 text-[#f5f5f7] backdrop:bg-black/70 sm:p-6">
      {open && <>
        <div className="mb-4 flex items-center justify-between gap-2"><h2 id="live-notifications-title" className="text-lg font-semibold">Notificaciones</h2><button type="button" onClick={close} aria-label="Cerrar notificaciones" className="grid size-11 place-items-center rounded-lg border border-white/15"><X aria-hidden="true" className="size-5"/></button></div>
        <p role="status" className="mb-3 text-sm text-[#b6b6bf]">{live.status==="retrying"?"Sin conexión o reconectando; los avisos se conservan.":live.status==="unauthorized"?"Sesión o permiso vencido.":live.status==="loading"?"Consultando avisos…":unread+" sin leer"}</p>
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {events.some(e=>!e.isRead) && <button type="button" disabled={busy||live.status!=="connected"} onClick={()=>void read()} className="btn-gold mb-3 rounded-lg px-3 py-2 text-sm">Marcar avisos visibles como leídos</button>}
        {unread>40 && <p className="mb-2 text-xs text-[#b6b6bf]">Hay más avisos pendientes. Lee este grupo para ver los siguientes.</p>}
        {live.status==="connected" && events.length===0 && <p className="text-sm">No hay avisos.</p>}
        <ul className="space-y-2">{events.map(e=><li key={e.id} className="rounded-lg border border-white/10 p-3">
          <p className={e.urgent?"text-sm font-semibold text-amber-300":"text-sm font-medium"}>{names[e.kind]??"Aviso"}</p>
          <p className="mt-1 text-xs text-[#b6b6bf]">{e.isRead?"Leído":"Pendiente"} · {new Date(e.createdAt).toLocaleString("es-MX")}</p>
          <p className="text-xs text-[#b6b6bf]">{e.category==="BOOKING"?"Consulta la agenda o tus citas para ver los detalles.":"Consulta Dispositivos para revisar tu actividad de seguridad."}</p>
        </li>)}</ul>
      </>}
    </dialog>
  </>;
}
