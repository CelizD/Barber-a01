"use client";

import { SupportAttachmentControl } from "./SupportAttachmentControl";
import { useEffect, useState } from "react";
import { useSupportReplyDrafts } from "@/hooks/useSupportReplyDrafts";
import { useSupportLiveResource } from "@/hooks/useSupportLiveResource";
import { Headphones, MessageSquare, Send } from "lucide-react";

type Ticket = {
  id: string; subject: string; category: string; priority: string; status: string;
  affectedModule?: string | null; errorCode?: string | null; createdAt: string; updatedAt: string;
};
type Message = { attachmentId?: string | null; canAttach?: boolean; id: string; senderRole: string; body: string; createdAt: string; isInternalNote?: boolean };

async function readJson<T extends object>(response: Response): Promise<T & { error?: string }> {
  const raw = await response.text();
  if (!raw) throw new Error(`El servidor respondió sin contenido (HTTP ${response.status}).`);
  let data: T & { error?: string };
  try { data = JSON.parse(raw) as T & { error?: string }; } catch { throw new Error(`Respuesta inválida del servidor (HTTP ${response.status}).`); }
  if (!response.ok) throw new Error(data.error || `Error HTTP ${response.status}`);
  return data;
}

export function SupportCenterPanel() {
  const [selected, setSelected] = useState<string>("");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [category, setCategory] = useState("TECHNICAL");
  const [priority, setPriority] = useState("MEDIUM");
  const [moduleName, setModuleName] = useState("General");
  const [errorCode, setErrorCode] = useState("");
  const [steps, setSteps] = useState("");
  const [expected, setExpected] = useState("");
  const [actual, setActual] = useState("");
  const replies = useSupportReplyDrafts(selected || null);
  const reply = replies.draft.body;
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");

  const ticketLive = useSupportLiveResource<{ tickets: Ticket[] }>("/api/support/tickets", 10000);
  const tickets = ticketLive.data?.tickets ?? [];
  const messageLive = useSupportLiveResource<{ messages: Message[] }>(
    selected && tickets.some(t => t.id === selected) ? `/api/support/tickets/${selected}/messages` : null, 5000,
  );
  const messages = messageLive.data?.messages ?? [];
  useEffect(() => {
    if (ticketLive.data) setSelected(current => current || ticketLive.data!.tickets[0]?.id || "");
  }, [ticketLive.data]);

  async function createTicket(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setFeedback("");
    try {
      const diagnostics = {
        pageUrl: window.location.origin + window.location.pathname,
        browserInfo: navigator.userAgent,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        language: navigator.language,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
      const data = await readJson<{ ticket: { id: string } }>(await fetch("/api/support/tickets", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject, message, category, priority, affectedModule: moduleName,
          errorCode, stepsToReproduce: steps, expectedBehavior: expected, actualBehavior: actual, diagnostics }),
      }));
      setSubject(""); setMessage(""); setErrorCode(""); setSteps(""); setExpected(""); setActual("");
      ticketLive.refresh(); setSelected(data.ticket.id); setFeedback("Ticket enviado al equipo de soporte Vorantheus.");
    } catch (e) { setFeedback(e instanceof Error ? e.message : "No se pudo crear el ticket."); }
    finally { setBusy(false); }
  }
  async function sendReply(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !selected || !tickets.some(t => t.id === selected) || messageLive.status === "unauthorized") return;
    setFeedback("");
    try {
      if (await replies.send(async (id, payload) => {
        await readJson<{ ok: boolean }>(await fetch("/api/support/tickets", { method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "reply", ticketId: id, body: payload.body, messageId: payload.messageId }) }));
      })) { messageLive.refresh(); ticketLive.refresh(); }
    } catch { setFeedback("No se pudo confirmar el envío. Reintenta sin cambiar el mensaje."); }
  }

  const current = tickets.find(t => t.id === selected);
  return <div className="space-y-5">
    <header className="flex items-center gap-3">
      <div className="rounded-xl border border-[#c9a45c]/30 bg-[#c9a45c]/10 p-3"><Headphones className="h-5 w-5 text-[#dfbe7a]" /></div>
      <div><h2 className="text-xl font-semibold">Soporte Vorantheus</h2><p className="text-xs text-[#a19d94]">Comunicación directa con el equipo de soporte de Barbertheus.</p></div>
    </header>
    <p role="status" className="text-xs text-[#a19d94]">{ticketLive.status === "unauthorized" || messageLive.status === "unauthorized" ? "Sesión o permiso vencido. Vuelve a iniciar sesión." : ticketLive.status === "retrying" || messageLive.status === "retrying" ? "Reconectando soporte…" : ticketLive.status === "connected" ? "Actualización automática activa" : "Conectando con soporte…"}</p>
    {feedback && <p role="status" className="rounded-lg border border-white/10 p-3 text-sm">{feedback}</p>}
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <form onSubmit={createTicket} className="surface-card rounded-xl p-5 space-y-3">
        <h3 className="font-semibold">Crear ticket de soporte</h3>
        <input required minLength={3} maxLength={180} value={subject} onChange={e=>setSubject(e.target.value)} placeholder="Asunto / resumen del problema" className="input-dark w-full rounded-lg px-3 py-2 text-sm" />
        <div className="grid grid-cols-2 gap-2">
          <select value={category} onChange={e=>setCategory(e.target.value)} className="input-dark rounded-lg px-3 py-2 text-sm">
            <option value="TECHNICAL">Error técnico</option><option value="ACCOUNT">Cuenta y acceso</option><option value="BILLING">Facturación</option><option value="FEATURE">Solicitud de función</option><option value="OTHER">Otro</option>
          </select>
          <select value={priority} onChange={e=>setPriority(e.target.value)} className="input-dark rounded-lg px-3 py-2 text-sm">
            <option value="LOW">Baja</option><option value="MEDIUM">Media</option><option value="HIGH">Alta</option><option value="URGENT">Urgente</option>
          </select>
        </div>
        <input value={moduleName} onChange={e=>setModuleName(e.target.value)} placeholder="Módulo afectado" className="input-dark w-full rounded-lg px-3 py-2 text-sm" />
        <input value={errorCode} onChange={e=>setErrorCode(e.target.value)} placeholder="Código de error (ej. HTTP 500, React #418)" className="input-dark w-full rounded-lg px-3 py-2 text-sm" />
        <textarea required minLength={3} maxLength={4000} rows={4} value={message} onChange={e=>setMessage(e.target.value)} placeholder="Describe qué ocurrió..." className="input-dark w-full rounded-lg px-3 py-2 text-sm" />
        <textarea rows={2} value={steps} onChange={e=>setSteps(e.target.value)} placeholder="Pasos para reproducir el error" className="input-dark w-full rounded-lg px-3 py-2 text-sm" />
        <textarea rows={2} value={expected} onChange={e=>setExpected(e.target.value)} placeholder="¿Qué debería ocurrir?" className="input-dark w-full rounded-lg px-3 py-2 text-sm" />
        <textarea rows={2} value={actual} onChange={e=>setActual(e.target.value)} placeholder="¿Qué ocurrió realmente?" className="input-dark w-full rounded-lg px-3 py-2 text-sm" />
        <p className="text-[11px] text-[#a19d94]">Adjunta automáticamente la ruta de la página (sin parámetros), navegador, idioma, zona horaria y tamaño de pantalla. No incluyas contraseñas, tokens ni datos personales en el ticket.</p>
        <button disabled={busy} className="btn-gold rounded-full px-5 py-2.5 text-sm disabled:opacity-50">{busy ? "Enviando..." : "Enviar ticket"}</button>
      </form>
      <section className="space-y-3">
        <div className="surface-card rounded-xl p-4">
          <h3 className="font-semibold mb-3">Mis tickets</h3>
          {tickets.length === 0 ? <p className="text-sm text-[#a19d94]">Todavía no tienes tickets.</p> : <div className="space-y-2 max-h-64 overflow-auto">
            {tickets.map(t=><button key={t.id} onClick={()=>setSelected(t.id)} className={`w-full text-left rounded-lg border p-3 ${selected===t.id?"border-[#c9a45c]/50 bg-[#c9a45c]/10":"border-white/10"}`}>
              <span className="block text-sm font-medium">{t.subject}</span><span className="text-[11px] text-[#a19d94]">{t.status} · {t.priority} · {new Date(t.createdAt).toLocaleDateString("es-MX",{timeZone:"America/Tijuana"})}</span>
            </button>)}
          </div>}
        </div>
        <div className="surface-card rounded-xl p-4 space-y-3">
          <h3 className="font-semibold flex items-center gap-2"><MessageSquare className="h-4 w-4"/> Conversación</h3>
          {current ? <><p className="text-xs text-[#a19d94]">{current.subject} · {current.status}</p>
            <div className="max-h-72 overflow-auto space-y-2">{messages.map(m=><div key={m.id} className="rounded-lg border border-white/10 p-3"><p className="text-[10px] text-[#c9a45c]">{m.senderRole} · {new Date(m.createdAt).toLocaleString("es-MX",{timeZone:"America/Tijuana"})}</p><p className="text-sm whitespace-pre-wrap">{m.body}</p><SupportAttachmentControl endpoint="/api/support/attachments" message={m} refresh={messageLive.refresh} /></div>)}</div>
            {current.status!=="CLOSED" && <form onSubmit={sendReply} className="flex gap-2"><input value={reply} disabled={replies.busy} maxLength={4000} onChange={e=>replies.edit({body:e.target.value})} placeholder="Escribe una respuesta..." className="input-dark min-w-0 flex-1 rounded-lg px-3 py-2 text-sm"/><button disabled={busy||replies.busy||!reply.trim()||messageLive.status==="unauthorized"} className="btn-gold rounded-lg px-3"><Send className="h-4 w-4"/></button></form>}
          </> : <p className="text-sm text-[#a19d94]">Selecciona un ticket para consultar la conversación.</p>}
        </div>
      </section>
    </div>
  </div>;
}
