"use client";

import { useState } from "react";
import { Check, Clock, Plus, Sparkles } from "lucide-react";
import { formatCurrency } from "@/lib/format";

export interface ServiceRow {
  id: string;
  name: string;
  description: string | null;
  category: string;
  durationMinutes: number;
  priceCents: number;
  isActive: boolean;
}

interface Props {
  currency: string;
  locale: string;
  initialServices: ServiceRow[];
}

export function ServicesPanel({ currency, locale, initialServices }: Props) {
  const [services, setServices] = useState(initialServices);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("Cortes");
  const [duration, setDuration] = useState("45");
  const [price, setPrice] = useState("450");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editPrice, setEditPrice] = useState("");
  const [editDuration, setEditDuration] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch("/api/services", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        description,
        category,
        durationMinutes: Number(duration || 45),
        priceCents: Math.round(Number(price || 0) * 100),
      }),
    });
    if (res.ok) {
      const data = await res.json();
      setServices((prev) => [...prev, data.service]);
      setName("");
      setDescription("");
      setFeedback(`Servicio "${data.service.name}" creado y asignado a barberos activos.`);
    }
  }

  async function handleToggleActive(svc: ServiceRow) {
    const res = await fetch("/api/services", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: svc.id, isActive: !svc.isActive }),
    });
    if (res.ok) {
      const data = await res.json();
      setServices((prev) => prev.map((s) => (s.id === svc.id ? data.service : s)));
      setFeedback(`Servicio "${svc.name}" ${data.service.isActive ? "activado" : "desactivado"}.`);
    }
  }

  async function handleSaveEdit(id: string) {
    const res = await fetch("/api/services", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id,
        durationMinutes: Number(editDuration || 45),
        priceCents: Math.round(Number(editPrice || 0) * 100),
      }),
    });
    if (res.ok) {
      const data = await res.json();
      setServices((prev) => prev.map((s) => (s.id === id ? data.service : s)));
      setEditingId(null);
      setFeedback("Tarifa y duración actualizadas.");
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <section className="lg:col-span-7 space-y-3">
        {feedback && (
          <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2 text-xs text-[#dfbe7a]">
            {feedback}
          </div>
        )}
        {services.map((svc) => {
          const isEditing = editingId === svc.id;
          return (
            <div key={svc.id} className="surface-card rounded-lg p-5 space-y-3">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-medium text-[#f4f1ea]">{svc.name}</h3>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-white/[0.06] text-[#a19d94]">
                      {svc.category}
                    </span>
                  </div>
                  {svc.description && (
                    <p className="text-xs text-[#a19d94] mt-1">{svc.description}</p>
                  )}
                  <div className="mt-2 flex items-center gap-4 text-xs">
                    <span className="font-semibold text-[#c9a45c]">
                      {formatCurrency(svc.priceCents, currency, locale)}
                    </span>
                    <span className="text-[#a19d94] inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5 text-[#c9a45c]" />
                      {svc.durationMinutes} min
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(svc.id);
                      setEditPrice(String(Math.round(svc.priceCents / 100)));
                      setEditDuration(String(svc.durationMinutes));
                    }}
                    className="btn-ghost px-2.5 py-1 rounded text-xs"
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleActive(svc)}
                    className={`px-2.5 py-1 rounded text-xs border ${
                      svc.isActive
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                        : "border-white/10 text-[#a19d94]"
                    }`}
                  >
                    {svc.isActive ? "Activo" : "Inactivo"}
                  </button>
                </div>
              </div>

              {isEditing && (
                <div className="pt-3 border-t border-white/[0.08] flex flex-wrap items-end gap-3">
                  <div>
                    <label className="block text-[11px] text-[#a19d94] mb-1">
                      Precio ({currency})
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={editPrice}
                      onChange={(e) => setEditPrice(e.target.value)}
                      className="input-dark rounded px-2.5 py-1.5 text-xs w-28"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#a19d94] mb-1">Duración (min)</label>
                    <input
                      type="number"
                      min={10}
                      max={240}
                      value={editDuration}
                      onChange={(e) => setEditDuration(e.target.value)}
                      className="input-dark rounded px-2.5 py-1.5 text-xs w-24"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSaveEdit(svc.id)}
                    className="btn-gold px-3 py-1.5 rounded text-xs flex items-center gap-1"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Guardar
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    className="btn-ghost px-3 py-1.5 rounded text-xs"
                  >
                    Cancelar
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </section>

      <form onSubmit={handleCreate} className="lg:col-span-5 surface-card rounded-xl p-6 space-y-3.5 h-fit">
        <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-[#c9a45c]" />
          Nuevo servicio
        </h3>
        <input
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Nombre (ej. Corte + Mascarilla)"
          className="input-dark w-full rounded-md px-3 py-2 text-sm"
        />
        <textarea
          rows={2}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Descripción breve para el cliente"
          className="input-dark w-full rounded-md px-3 py-2 text-xs"
        />
        <div className="grid grid-cols-3 gap-2.5">
          <div>
            <label className="block text-[11px] text-[#a19d94] mb-1">Categoría</label>
            <input
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="input-dark w-full rounded-md px-2.5 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#a19d94] mb-1">Minutos</label>
            <input
              type="number"
              min={10}
              max={240}
              required
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
              className="input-dark w-full rounded-md px-2.5 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#a19d94] mb-1">Precio ({currency})</label>
            <input
              type="number"
              min={0}
              required
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              className="input-dark w-full rounded-md px-2.5 py-2 text-xs"
            />
          </div>
        </div>
        <button type="submit" className="btn-gold w-full py-2.5 rounded-md text-sm flex items-center justify-center gap-1.5">
          <Plus className="h-4 w-4" />
          Crear servicio
        </button>
      </form>
    </div>
  );
}
