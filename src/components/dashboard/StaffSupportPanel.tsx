"use client";

import { SupportAttachmentControl } from "./SupportAttachmentControl";
import { useEffect, useState } from "react";
import { BookOpen, MessageSquare, Send } from "lucide-react";
import { useSupportReplyDrafts } from "@/hooks/useSupportReplyDrafts";
import { useSupportLiveResource } from "@/hooks/useSupportLiveResource";

interface TicketRow {
  id: string;
  tenantId: string;
  tenantName: string;
  assignedStaffUserId: string | null;
  category: string;
  priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  status: "OPEN" | "IN_PROGRESS" | "RESOLVED" | "CLOSED";
  subject: string;
  affectedModule?: string | null;
  pageUrl?: string | null;
  browserInfo?: string | null;
  errorCode?: string | null;
  stepsToReproduce?: string | null;
  expectedBehavior?: string | null;
  actualBehavior?: string | null;
  firstResponseDueAt: string;
  firstResponseAt: string | null;
  slaEscalatedAt: string | null;
  satisfactionRating: number | null;
  createdAt: string;
}

interface MessageRow {
  id: string;
  senderRole: string;
  senderName: string | null;
  body: string;
  attachmentId?: string | null;
  canAttach?: boolean;
  attachmentUrl: string | null;
  isInternalNote: boolean;
  createdAt: string;
}

interface KbArticle {
  id: string;
  slug: string;
  category: string;
  title: string;
  content: string;
  isPublished: boolean;
}

const CANNED_RESPONSES = [
  "Hola, ya revisamos tu cuenta y aplicamos la corrección. ¿Nos confirmas si ya lo ves reflejado?",
  "Hemos extendido tu periodo de cortesía +7 días mientras completamos la configuración contigo.",
  "Para compartir tu agenda 24/7 usa tu enlace directo en cita-barber.vorantheus.com.",
];

export function StaffSupportPanel({
  tenants,
  initialSubTab = "tickets",
}: {
  tenants: { id: string; name: string }[];
  initialSubTab?: "tickets" | "kb";
}) {
  const [subTab, setSubTab] = useState<"tickets" | "kb">(initialSubTab);
  type Sla = {
    openCount: number;
    overdueCount: number;
    resolvedCount: number;
    avgFirstResponseMinutes: number;
    avgSatisfaction: number | null;
  };
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const replies = useSupportReplyDrafts(selectedTicketId);
  const { body: replyBody, isInternalNote } = replies.draft;

  // Create ticket
  const [newTenantId, setNewTenantId] = useState(tenants[0]?.id ?? "");
  const [newSubject, setNewSubject] = useState("");
  const [newMessage, setNewMessage] = useState("");
  const [newPriority, setNewPriority] = useState<"LOW" | "MEDIUM" | "HIGH" | "URGENT">("MEDIUM");

  // KB
  const [articles, setArticles] = useState<KbArticle[]>([]);
  const [kbTitle, setKbTitle] = useState("");
  const [kbCategory, setKbCategory] = useState("Primeros pasos");
  const [kbContent, setKbContent] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  const ticketsLive = useSupportLiveResource<{ tickets: TicketRow[]; sla: Sla; agents: { id: string; name: string }[] }>(subTab === "tickets" ? "/api/admin/tickets" : null, 10000);
  const tickets = ticketsLive.data?.tickets ?? [];
  const sla = ticketsLive.data?.sla ?? null;
  const messageLive = useSupportLiveResource<{ messages: MessageRow[] }>(
    subTab === "tickets" && selectedTicketId && tickets.some(t => t.id === selectedTicketId) ? `/api/admin/tickets/${selectedTicketId}/messages` : null,
    5000,
  );
  const messages = messageLive.data?.messages ?? [];
  useEffect(() => {
    if (ticketsLive.data) setSelectedTicketId(current =>
      current ?? ticketsLive.data!.tickets[0]?.id ?? null);
  }, [ticketsLive.data]);

  async function loadKb() {
    const res = await fetch("/api/admin/kb");
    if (res.ok) {
      const d = await res.json();
      setArticles(d.articles ?? []);
    }
  }

  useEffect(() => {
    void loadKb();
  }, []);


  async function handleCreateTicket(e: React.FormEvent) {
    e.preventDefault();
    if (!newTenantId) return;
    const res = await fetch("/api/admin/tickets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tenantId: newTenantId,
        subject: newSubject,
        message: newMessage,
        priority: newPriority,
      }),
    });
    if (res.ok) {
      setNewSubject("");
      setNewMessage("");
      setFeedback("Ticket creado correctamente.");
      ticketsLive.refresh();
    }
  }

  async function handleReply(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTicketId || !tickets.some(t => t.id === selectedTicketId) || messageLive.status === "unauthorized") return;
    setFeedback(null);
    try {
      if (await replies.send(async (id, payload) => {
        const res = await fetch(`/api/admin/tickets/${id}/messages`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error("No se pudo confirmar el envío. Reintenta sin cambiar el mensaje.");
      })) { messageLive.refresh(); ticketsLive.refresh(); }
    } catch { setFeedback("No se pudo confirmar el envío. Reintenta sin cambiar el mensaje."); }
  }

  async function assignTicket(id: string, assignedStaffUserId: string | null) {
    const response = await fetch("/api/admin/tickets", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, assignedStaffUserId }) });
    if (!response.ok) setFeedback("No se pudo asignar el ticket.");
    else { setFeedback("Asignación actualizada."); ticketsLive.refresh(); }
  }

  async function handleStatusChange(id: string, status: TicketRow["status"]) {
    await fetch("/api/admin/tickets", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, status }),
    });
    ticketsLive.refresh();
  }

  async function handleCreateKb(e: React.FormEvent) {
    e.preventDefault();
    const slug = kbTitle
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const res = await fetch("/api/admin/kb", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: kbTitle, slug, category: kbCategory, content: kbContent }),
    });
    if (res.ok) {
      setKbTitle("");
      setKbContent("");
      setFeedback("Artículo publicado en Base de Conocimientos.");
      await loadKb();
    }
  }

  const selectedTicket = tickets.find((t) => t.id === selectedTicketId) ?? null;

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-white/[0.1] flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-[-0.025em]">
            Centro de Soporte Conversacional y Base de Conocimientos
          </h2>
          <p className="text-xs text-[#86868b] mt-1">
            Conversaciones Staff ↔ Barbería, notas internas, respuestas rápidas, SLA y guías.
          </p>
        </div>

        <div className="inline-flex gap-1.5 bg-white/[0.04] p-1 rounded-full border border-white/[0.09]">
          <button
            type="button"
            onClick={() => setSubTab("tickets")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium flex items-center gap-1.5 ${
              subTab === "tickets" ? "bg-[#f5f5f7] text-black font-semibold" : "text-[#86868b]"
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            Tickets y Chat
          </button>
          <button
            type="button"
            onClick={() => setSubTab("kb")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium flex items-center gap-1.5 ${
              subTab === "kb" ? "bg-[#f5f5f7] text-black font-semibold" : "text-[#86868b]"
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            Base de Conocimientos
          </button>
        </div>
      </div>

      {subTab === "tickets" && <p role="status" className="text-xs text-[#86868b]">{ticketsLive.status === "unauthorized" || messageLive.status === "unauthorized" ? "Sesión o permiso vencido. Vuelve a iniciar sesión." : ticketsLive.status === "retrying" || messageLive.status === "retrying" ? "Reconectando soporte…" : ticketsLive.status === "connected" ? "Actualización automática activa" : "Conectando con soporte…"}</p>}
      {feedback && (
        <div className="border-y border-[#d4b06a]/30 bg-[#d4b06a]/[0.07] px-4 py-2.5 text-xs text-[#e6c88a]">
          {feedback}
        </div>
      )}

      {subTab === "tickets" ? (
        <div className="space-y-6">
          {/* SLA Strip */}
          {sla && (
            <div className="grid grid-cols-2 sm:grid-cols-4 border-y border-white/[0.1] divide-y sm:divide-y-0 sm:divide-x divide-white/[0.1] text-xs">
              <div className="py-3.5 sm:px-4 first:sm:pl-0">
                <p className="text-[#86868b]">Tickets abiertos</p>
                <p className="text-xl font-semibold mt-1 tabular-nums">{sla.openCount}</p>
                {sla.overdueCount > 0 && <p className="text-red-400">{sla.overdueCount} SLA vencidos (últimos 100)</p>}
              </div>
              <div className="py-3.5 sm:px-4">
                <p className="text-[#86868b]">Resueltos</p>
                <p className="text-xl font-semibold text-emerald-400 mt-1 tabular-nums">
                  {sla.resolvedCount}
                </p>
              </div>
              <div className="py-3.5 sm:px-4">
                <p className="text-[#86868b]">1.ª respuesta prom.</p>
                <p className="text-xl font-semibold mt-1 tabular-nums">
                  {sla.avgFirstResponseMinutes} min
                </p>
              </div>
              <div className="py-3.5 sm:px-4">
                <p className="text-[#86868b]">Satisfacción</p>
                <p className="text-xl font-semibold text-[#d4b06a] mt-1 tabular-nums">
                  {sla.avgSatisfaction ? `${sla.avgSatisfaction} / 5` : "—"}
                </p>
              </div>
            </div>
          )}

          {/* Create Ticket Bar */}
          <form onSubmit={handleCreateTicket} className="grid grid-cols-1 sm:grid-cols-4 gap-3 pb-6 border-b border-white/[0.1]">
            <select
              value={newTenantId}
              onChange={(e) => setNewTenantId(e.target.value)}
              className="input-dark rounded-xl px-3 py-2 text-xs"
            >
              {tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <input
              required
              value={newSubject}
              onChange={(e) => setNewSubject(e.target.value)}
              placeholder="Asunto del ticket"
              className="input-dark rounded-xl px-3 py-2 text-xs"
            />
            <input
              required
              value={newMessage}
              onChange={(e) => setNewMessage(e.target.value)}
              placeholder="Mensaje inicial para la barbería"
              className="input-dark rounded-xl px-3 py-2 text-xs"
            />
            <div className="flex gap-2">
              <select
                value={newPriority}
                onChange={(e) => setNewPriority(e.target.value as TicketRow["priority"])}
                className="input-dark rounded-xl px-2.5 py-2 text-xs"
              >
                <option value="LOW">Baja</option>
                <option value="MEDIUM">Media</option>
                <option value="HIGH">Alta</option>
                <option value="URGENT">Urgente</option>
              </select>
              <button type="submit" className="btn-apple-white flex-1 rounded-full text-xs px-3">
                Abrir
              </button>
            </div>
          </form>

          {/* Split Tickets List + Live Conversation */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 border-y border-white/[0.1] divide-y divide-white/[0.08]">
              {tickets.length === 0 ? (
                <p className="py-8 text-xs text-[#86868b]">Sin tickets registrados.</p>
              ) : (
                tickets.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedTicketId(t.id)}
                    className={`w-full py-3.5 px-3 text-left transition-colors ${
                      selectedTicketId === t.id ? "bg-white/[0.06]" : "hover:bg-white/[0.02]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[#f5f5f7] truncate">{t.subject}</span>
                      <span className="text-[10px] text-[#d4b06a] shrink-0">{t.status}</span>
                    </div>
                    <p className="text-[11px] text-[#86868b] mt-1">
                      {t.tenantName} · Prioridad {t.priority}
                    </p>
                  </button>
                ))
              )}
            </div>

            <div className="lg:col-span-7 lg:border-l lg:border-white/[0.1] lg:pl-6 space-y-4">
              {selectedTicket ? (
                <>
                  <div className="pb-3 border-b border-white/[0.1] flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold">{selectedTicket.subject}</p>
                      <p className="text-xs text-[#86868b]">{selectedTicket.tenantName}</p>
                    </div>
                    <label className="text-xs text-[#86868b]">Agente asignado
                      <select aria-label="Agente asignado" className="input-dark rounded-lg px-2 py-1 ml-2" value={selectedTicket.assignedStaffUserId ?? ""} onChange={e => void assignTicket(selectedTicket.id, e.target.value || null)}>
                        <option value="">Sin asignar</option>
                        {selectedTicket.assignedStaffUserId && !ticketsLive.data?.agents.some(a => a.id === selectedTicket.assignedStaffUserId) && <option value={selectedTicket.assignedStaffUserId}>Agente no disponible</option>}
                        {ticketsLive.data?.agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                    </label>
                    <select
                      value={selectedTicket.status}
                      onChange={(e) =>
                        handleStatusChange(
                          selectedTicket.id,
                          e.target.value as TicketRow["status"],
                        )
                      }
                      className="input-dark rounded-full px-3 py-1 text-xs"
                    >
                      <option value="OPEN">OPEN</option>
                      <option value="IN_PROGRESS">IN_PROGRESS</option>
                      <option value="RESOLVED">RESOLVED</option>
                      <option value="CLOSED">CLOSED</option>
                    </select>
                  </div>

                  {(selectedTicket.affectedModule || selectedTicket.errorCode || selectedTicket.pageUrl || selectedTicket.stepsToReproduce || selectedTicket.expectedBehavior || selectedTicket.actualBehavior || selectedTicket.browserInfo) && (
                    <section className="rounded-xl border border-amber-500/20 bg-amber-500/[0.04] p-4 space-y-2 text-xs">
                      <p className="font-semibold text-amber-200">Diagnóstico técnico enviado por la barbería</p>
                      {selectedTicket.affectedModule && <p><strong>Módulo:</strong> {selectedTicket.affectedModule}</p>}
                      {selectedTicket.errorCode && <p><strong>Error:</strong> {selectedTicket.errorCode}</p>}
                      {selectedTicket.pageUrl && <p className="break-all"><strong>URL:</strong> {selectedTicket.pageUrl}</p>}
                      {selectedTicket.stepsToReproduce && <p className="whitespace-pre-wrap"><strong>Pasos:</strong> {selectedTicket.stepsToReproduce}</p>}
                      {selectedTicket.expectedBehavior && <p className="whitespace-pre-wrap"><strong>Esperado:</strong> {selectedTicket.expectedBehavior}</p>}
                      {selectedTicket.actualBehavior && <p className="whitespace-pre-wrap"><strong>Obtenido:</strong> {selectedTicket.actualBehavior}</p>}
                      {selectedTicket.browserInfo && <details><summary className="cursor-pointer text-amber-200">Información del navegador</summary><p className="mt-1 break-all">{selectedTicket.browserInfo}</p></details>}
                    </section>
                  )}

                  <p className="text-xs text-[#a19d94]">Primera respuesta: {selectedTicket.firstResponseAt ? "respondido" : new Date(selectedTicket.firstResponseDueAt).toLocaleString("es-MX")} {selectedTicket.slaEscalatedAt ? " · SLA escalado" : ""}</p>
                  <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
                    {messages.map((m) => (
                      <div
                        key={m.id}
                        className={`py-2.5 px-3.5 rounded-xl text-xs border ${
                          m.isInternalNote
                            ? "border-amber-500/30 bg-amber-500/[0.06] text-amber-200"
                            : m.senderRole === "STAFF"
                              ? "border-white/[0.1] bg-white/[0.04]"
                              : "border-white/[0.08] bg-black"
                        }`}
                      >
                        <div className="flex justify-between text-[10px] text-[#86868b] mb-1">
                          <span>
                            {m.senderRole === "STAFF" ? "Staff Vorantheus" : "Barbería"}{" "}
                            {m.isInternalNote ? "· Nota interna" : ""}
                          </span>
                          <span>{new Date(m.createdAt).toLocaleString("es-MX")}</span>
                        </div>
                        <p className="text-[#f5f5f7] whitespace-pre-wrap">{m.body}</p><SupportAttachmentControl endpoint="/api/admin/support-attachments" message={m} refresh={messageLive.refresh} />
                      </div>
                    ))}
                  </div>

                  {/* Canned Responses */}
                  <div className="flex flex-wrap gap-1.5">
                    {CANNED_RESPONSES.map((txt, idx) => (
                      <button
                        key={idx}
                        type="button"
                        disabled={replies.busy}
                        onClick={() => replies.edit({ body: txt })}
                        className="btn-ghost px-2.5 py-1 rounded-full text-[11px] text-[#86868b]"
                      >
                        Respuesta rápida #{idx + 1}
                      </button>
                    ))}
                  </div>

                  <form onSubmit={handleReply} className="space-y-2.5">
                    <textarea
                      required
                      rows={2}
                      value={replyBody}
                      disabled={replies.busy}
                      maxLength={4000}
                      onChange={(e) => replies.edit({ body: e.target.value })}
                      placeholder="Escribe tu respuesta..."
                      className="input-dark w-full rounded-xl px-3.5 py-2.5 text-xs"
                    />
                    <div className="flex items-center justify-between">
                      <label className="flex items-center gap-2 text-xs text-[#86868b] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isInternalNote}
                          disabled={replies.busy}
                          onChange={(e) => replies.edit({ isInternalNote: e.target.checked })}
                          className="accent-[#d4b06a]"
                        />
                        Nota interna (no visible para el cliente)
                      </label>
                      <button
                        type="submit"
                        disabled={replies.busy || !replyBody.trim() || messageLive.status === "unauthorized"}
                        className="btn-gold px-4 py-2 rounded-full text-xs flex items-center gap-1.5"
                      >
                        <Send className="h-3.5 w-3.5" />
                        Enviar
                      </button>
                    </div>
                  </form>
                </>
              ) : (
                <p className="text-xs text-[#86868b]">Selecciona un ticket para ver la conversación.</p>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          <form onSubmit={handleCreateKb} className="space-y-3 pb-6 border-b border-white/[0.1]">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                required
                value={kbTitle}
                onChange={(e) => setKbTitle(e.target.value)}
                placeholder="Título de la guía o artículo"
                className="input-dark sm:col-span-2 rounded-xl px-3.5 py-2.5 text-sm"
              />
              <input
                value={kbCategory}
                onChange={(e) => setKbCategory(e.target.value)}
                placeholder="Categoría"
                className="input-dark rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>
            <textarea
              required
              rows={3}
              value={kbContent}
              onChange={(e) => setKbContent(e.target.value)}
              placeholder="Contenido paso a paso..."
              className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
            <button type="submit" className="btn-apple-white px-5 py-2 rounded-full text-xs">
              Publicar artículo
            </button>
          </form>

          <div className="border-y border-white/[0.1] divide-y divide-white/[0.08]">
            {articles.map((a) => (
              <article key={a.id} className="py-4 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#f5f5f7]">{a.title}</span>
                  <span className="text-[#d4b06a]">{a.category}</span>
                </div>
                <p className="text-xs text-[#86868b] whitespace-pre-line">{a.content}</p>
              </article>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
