"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Bell, CheckCircle2, Wrench } from "lucide-react";

interface AnnouncementRow {
  id: string;
  title: string;
  body: string;
  severity: "INFO" | "WARNING" | "CRITICAL";
  isActive: boolean;
  createdAt: string;
}

export function StaffInfrastructurePanel() {
  const [announcements, setAnnouncements] = useState<AnnouncementRow[]>([]);
  const [maintenanceMode, setMaintenanceMode] = useState(false);
  const [maintenanceMessage, setMaintenanceMessage] = useState("");
  const [defaultTrialDays, setDefaultTrialDays] = useState(7);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [severity, setSeverity] = useState<"INFO" | "WARNING" | "CRITICAL">("INFO");
  const [health, setHealth] = useState<{ status?: string; database?: string } | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function load() {
    const [rAnn, rHealth] = await Promise.all([
      fetch("/api/admin/announcements").then((r) => r.json()).catch(() => null),
      fetch("/api/health").then((r) => r.json()).catch(() => null),
    ]);
    if (rAnn) {
      setAnnouncements(rAnn.announcements ?? []);
      setMaintenanceMode(Boolean(rAnn.maintenanceMode));
      setMaintenanceMessage(rAnn.maintenanceMessage ?? "");
      setDefaultTrialDays(rAnn.defaultTrialDays ?? 7);
    }
    if (rHealth) setHealth(rHealth);
  }

  useEffect(() => {
    void load();
  }, []);

  async function handlePublish(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch("/api/admin/announcements", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, body, severity }),
    });
    if (res.ok) {
      setTitle("");
      setBody("");
      setFeedback("Anuncio publicado.");
      await load();
    }
  }

  async function handleSaveMaintenance(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch("/api/admin/announcements", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "maintenance",
        maintenanceMode,
        maintenanceMessage,
        defaultTrialDays,
      }),
    });
    if (res.ok) {
      setFeedback("Configuración de mantenimiento y días de prueba guardada.");
    }
  }

  return (
    <div className="space-y-10">
      {feedback && (
        <div className="border-y border-[#d4b06a]/30 bg-[#d4b06a]/[0.07] px-4 py-2.5 text-xs text-[#e6c88a]">
          {feedback}
        </div>
      )}

      {/* Service Health Strip */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold tracking-[-0.02em] flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          Estado de Servicios
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 border-y border-white/[0.1] divide-y sm:divide-y-0 sm:divide-x divide-white/[0.1] text-xs">
          <div className="py-4 sm:px-4 first:sm:pl-0">
            <p className="text-[#86868b]">API Principal</p>
            <p className="text-sm font-semibold text-emerald-400 mt-1">
              {health?.status === "ok" ? "Operativo (200 OK)" : "Verificando..."}
            </p>
          </div>
          <div className="py-4 sm:px-4">
            <p className="text-[#86868b]">PostgreSQL / Supabase</p>
            <p className="text-sm font-semibold text-emerald-400 mt-1">
              {health?.database === "connected" ? "Conectado" : "Revisar"}
            </p>
          </div>
          <div className="py-4 sm:px-4">
            <p className="text-[#86868b]">Modo Mantenimiento</p>
            <p className={`text-sm font-semibold mt-1 ${maintenanceMode ? "text-amber-300" : "text-[#f5f5f7]"}`}>
              {maintenanceMode ? "ACTIVO" : "Inactivo (Normal)"}
            </p>
          </div>
        </div>
      </section>

      {/* Maintenance & Trial Days */}
      <form onSubmit={handleSaveMaintenance} className="space-y-4 pb-8 border-b border-white/[0.1]">
        <h3 className="text-base font-semibold flex items-center gap-2">
          <Wrench className="h-4 w-4 text-[#d4b06a]" />
          Modo Mantenimiento y Prueba Gratuita
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="flex items-center gap-3 text-xs text-[#f5f5f7] cursor-pointer">
            <input
              type="checkbox"
              checked={maintenanceMode}
              onChange={(e) => setMaintenanceMode(e.target.checked)}
              className="h-4 w-4 accent-[#d4b06a]"
            />
            Activar aviso de mantenimiento global
          </label>
          <div>
            <label className="block text-xs text-[#86868b] mb-1">Días de prueba gratis al registrarse</label>
            <input
              type="number"
              min={1}
              max={90}
              value={defaultTrialDays}
              onChange={(e) => setDefaultTrialDays(Number(e.target.value))}
              className="input-dark w-32 rounded-xl px-3 py-2 text-sm"
            />
          </div>
        </div>
        <input
          value={maintenanceMessage}
          onChange={(e) => setMaintenanceMessage(e.target.value)}
          placeholder="Mensaje de mantenimiento programado (opcional)"
          className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
        />
        <button type="submit" className="btn-apple-white px-5 py-2 rounded-full text-xs">
          Guardar configuración
        </button>
      </form>

      {/* Global Announcements */}
      <section className="space-y-4">
        <h3 className="text-base font-semibold flex items-center gap-2">
          <Bell className="h-4 w-4 text-[#d4b06a]" />
          Anuncios globales para barberías
        </h3>
        <form onSubmit={handlePublish} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Título del aviso"
              className="input-dark sm:col-span-2 rounded-xl px-3.5 py-2.5 text-sm"
            />
            <select
              value={severity}
              onChange={(e) => setSeverity(e.target.value as "INFO" | "WARNING" | "CRITICAL")}
              className="input-dark rounded-xl px-3.5 py-2.5 text-sm"
            >
              <option value="INFO">Informativo</option>
              <option value="WARNING">Advertencia</option>
              <option value="CRITICAL">Crítico</option>
            </select>
          </div>
          <textarea
            required
            rows={2}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Mensaje visible para dueños de barberías..."
            className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
          />
          <button type="submit" className="btn-gold px-5 py-2 rounded-full text-xs">
            Publicar anuncio
          </button>
        </form>

        <div className="border-y border-white/[0.1] divide-y divide-white/[0.08]">
          {announcements.map((a) => (
            <div key={a.id} className="py-3.5 flex items-start justify-between gap-4 text-xs">
              <div>
                <p className="font-semibold text-[#f5f5f7] flex items-center gap-1.5">
                  {a.severity === "CRITICAL" && <AlertTriangle className="h-3.5 w-3.5 text-red-400" />}
                  {a.title}
                </p>
                <p className="text-[#86868b] mt-1">{a.body}</p>
              </div>
              <span className="text-[11px] text-[#86868b] shrink-0">
                {new Date(a.createdAt).toLocaleDateString("es-MX")}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
