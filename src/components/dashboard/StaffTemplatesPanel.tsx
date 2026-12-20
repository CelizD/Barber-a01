"use client";

import { useEffect, useState } from "react";
import { Mail, Save } from "lucide-react";

interface TemplateRow {
  id: string;
  code: string;
  name: string;
  channel: string;
  subject: string;
  bodyTemplate: string;
  variablesJson: string[];
  isActive: boolean;
}

const SAMPLE_VARS: Record<string, string> = {
  tenant_name: "Vorantheus Grooming Club",
  owner_name: "Carlos Méndez",
  trial_ends_at: "27 Dic 2026",
  amount: "$999.00 MXN",
  recipient_name: "Barbería Roma",
  voucher_code: "VOR-GIFT-9X2K",
  benefit: "1 mes gratis en Plan Pro",
  maintenance_window: "Domingo 02:00–03:00 CDMX",
};

function renderPreview(text: string): string {
  return text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => SAMPLE_VARS[key] ?? `{{${key}}}`);
}

export function StaffTemplatesPanel() {
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [bodyTemplate, setBodyTemplate] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  async function load() {
    const res = await fetch("/api/admin/templates");
    if (res.ok) {
      const d = await res.json();
      const list = (d.templates ?? []) as TemplateRow[];
      setTemplates(list);
      if (!selectedId && list[0]) {
        setSelectedId(list[0].id);
        setSubject(list[0].subject);
        setBodyTemplate(list[0].bodyTemplate);
      }
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function selectTemplate(t: TemplateRow) {
    setSelectedId(t.id);
    setSubject(t.subject);
    setBodyTemplate(t.bodyTemplate);
    setFeedback(null);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedId) return;
    const res = await fetch("/api/admin/templates", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: selectedId, subject, bodyTemplate }),
    });
    if (res.ok) {
      setFeedback("Plantilla guardada correctamente.");
      await load();
    }
  }

  const active = templates.find((t) => t.id === selectedId) ?? null;

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-white/[0.1]">
        <h2 className="text-xl font-semibold tracking-[-0.025em] flex items-center gap-2">
          <Mail className="h-5 w-5 text-[#d4b06a]" />
          Plantillas de Correo y Notificaciones
        </h2>
        <p className="text-xs text-[#86868b] mt-1">
          Edita asuntos, mensajes y variables dinámicas con vista previa en vivo.
        </p>
      </div>

      {feedback && (
        <div className="border-y border-emerald-500/30 bg-emerald-500/[0.07] px-4 py-2.5 text-xs text-emerald-300">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 border-y border-white/[0.1] divide-y divide-white/[0.08]">
          {templates.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => selectTemplate(t)}
              className={`w-full py-3.5 px-3 text-left text-xs transition-colors ${
                selectedId === t.id ? "bg-white/[0.06]" : "hover:bg-white/[0.02]"
              }`}
            >
              <p className="font-semibold text-[#f5f5f7]">{t.name}</p>
              <p className="text-[11px] text-[#86868b] font-mono mt-0.5">
                {t.code} · {t.channel}
              </p>
            </button>
          ))}
        </div>

        <form onSubmit={handleSave} className="lg:col-span-8 lg:border-l lg:border-white/[0.1] lg:pl-6 space-y-4">
          {active ? (
            <>
              <div>
                <label className="block text-xs text-[#86868b] mb-1">Asunto</label>
                <input
                  required
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs text-[#86868b] mb-1">
                  Cuerpo del mensaje (Variables:{" "}
                  {active.variablesJson.map((v) => `{{${v}}}`).join(", ") || "ninguna"})
                </label>
                <textarea
                  required
                  rows={5}
                  value={bodyTemplate}
                  onChange={(e) => setBodyTemplate(e.target.value)}
                  className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </div>

              <div className="border-y border-white/[0.1] py-4 space-y-1.5 text-xs">
                <p className="text-[11px] uppercase tracking-[0.16em] text-[#d4b06a]">
                  Vista previa con datos reales
                </p>
                <p className="font-semibold text-[#f5f5f7]">{renderPreview(subject)}</p>
                <p className="text-[#86868b] whitespace-pre-line">{renderPreview(bodyTemplate)}</p>
              </div>

              <button
                type="submit"
                className="btn-apple-white px-5 py-2 rounded-full text-xs flex items-center gap-1.5"
              >
                <Save className="h-3.5 w-3.5" />
                Guardar plantilla
              </button>
            </>
          ) : (
            <p className="text-xs text-[#86868b]">Selecciona una plantilla para editar.</p>
          )}
        </form>
      </div>
    </div>
  );
}
