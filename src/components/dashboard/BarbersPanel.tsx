"use client";

import { useState } from "react";
import { CalendarClock, Camera, Check, Plus } from "lucide-react";

export interface BarberItem {
  id: string;
  displayName: string;
  specialty: string;
  avatarUrl: string | null;
  commissionRate: number;
  isActive: boolean;
}

interface DaySchedule {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  isWorking: boolean;
}

const DAY_NAMES = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

function defaultWeek(): DaySchedule[] {
  return Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    startTime: "09:00",
    endTime: "20:00",
    isWorking: dayOfWeek !== 0,
  }));
}

async function resizeImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 200;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("Canvas no disponible"));
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      img.onerror = () => reject(new Error("No se pudo leer la imagen"));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error("Error leyendo archivo"));
    reader.readAsDataURL(file);
  });
}

interface Props {
  initialBarbers: BarberItem[];
  onBarbersChanged: (barbers: BarberItem[]) => void;
}

export function BarbersPanel({ initialBarbers, onBarbersChanged }: Props) {
  const [barbers, setBarbers] = useState(initialBarbers);
  const [newName, setNewName] = useState("");
  const [newSpecialty, setNewSpecialty] = useState("");
  const [newCommission, setNewCommission] = useState(40);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [scheduleBarberId, setScheduleBarberId] = useState<string | null>(null);
  const [days, setDays] = useState<DaySchedule[]>(defaultWeek());
  const [savingSchedule, setSavingSchedule] = useState(false);

  function syncBarbers(next: BarberItem[]) {
    setBarbers(next);
    onBarbersChanged(next);
  }

  async function handleCreateBarber(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch("/api/barbers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: newName,
        specialty: newSpecialty,
        commissionRate: Number(newCommission),
      }),
    });
    if (res.ok) {
      const data = await res.json();
      syncBarbers([...barbers, data.barber]);
      setNewName("");
      setNewSpecialty("");
      setFeedback(`Barbero ${data.barber.displayName} registrado con horario L–S.`);
    }
  }

  async function handleAvatarUpload(barberId: string, file: File | null) {
    if (!file) return;
    setFeedback(null);
    try {
      const avatarUrl = await resizeImageToDataUrl(file);
      const res = await fetch(`/api/barbers/${barberId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarUrl }),
      });
      if (res.ok) {
        const data = await res.json();
        syncBarbers(barbers.map((b) => (b.id === barberId ? data.barber : b)));
        setFeedback("Foto de barbero actualizada.");
      }
    } catch {
      setFeedback("No se pudo procesar la imagen seleccionada.");
    }
  }

  async function handleToggleActive(barber: BarberItem) {
    const res = await fetch(`/api/barbers/${barber.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: !barber.isActive }),
    });
    if (res.ok) {
      const data = await res.json();
      syncBarbers(barbers.map((b) => (b.id === barber.id ? data.barber : b)));
      setFeedback(`${barber.displayName} ahora está ${data.barber.isActive ? "activo" : "inactivo"}.`);
    }
  }

  async function openScheduleEditor(barberId: string) {
    setScheduleBarberId(barberId);
    const res = await fetch(`/api/barbers/${barberId}/schedule`);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.days) && data.days.length === 7) {
        setDays(data.days);
        return;
      }
    }
    setDays(defaultWeek());
  }

  async function handleSaveSchedule() {
    if (!scheduleBarberId) return;
    setSavingSchedule(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/barbers/${scheduleBarberId}/schedule`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days }),
      });
      if (res.ok) {
        setFeedback("Horario semanal actualizado correctamente.");
        setScheduleBarberId(null);
      } else {
        const data = await res.json();
        setFeedback(data.error ?? "No se pudo guardar el horario");
      }
    } finally {
      setSavingSchedule(false);
    }
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2 text-xs text-[#dfbe7a]">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 space-y-3">
          {barbers.map((barber) => {
            const isEditingSchedule = scheduleBarberId === barber.id;
            return (
              <div key={barber.id} className="surface-card rounded-lg p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5">
                    <label className="relative h-12 w-12 rounded-full overflow-hidden border border-[#c9a45c]/35 bg-white/[0.06] flex items-center justify-center cursor-pointer group shrink-0">
                      {barber.avatarUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={barber.avatarUrl}
                          alt={barber.displayName}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span className="text-xs font-semibold text-[#c9a45c]">
                          {barber.displayName
                            .split(" ")
                            .map((p) => p[0])
                            .join("")
                            .slice(0, 2)}
                        </span>
                      )}
                      <span className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                        <Camera className="h-4 w-4 text-[#f4f1ea]" />
                      </span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => handleAvatarUpload(barber.id, e.target.files?.[0] ?? null)}
                      />
                    </label>
                    <div>
                      <h3 className="font-medium text-[#f4f1ea]">{barber.displayName}</h3>
                      <p className="text-xs text-[#a19d94] mt-0.5">{barber.specialty}</p>
                      <p className="text-xs text-[#c9a45c] mt-1">
                        Comisión: {barber.commissionRate}% · clic en foto para cambiar avatar
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        isEditingSchedule ? setScheduleBarberId(null) : openScheduleEditor(barber.id)
                      }
                      className="btn-ghost px-2.5 py-1.5 rounded text-xs flex items-center gap-1.5"
                    >
                      <CalendarClock className="h-3.5 w-3.5 text-[#c9a45c]" />
                      Horario L–D
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleActive(barber)}
                      className={`text-xs px-2.5 py-1.5 rounded border ${
                        barber.isActive
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                          : "border-white/10 text-[#a19d94]"
                      }`}
                    >
                      {barber.isActive ? "Activo" : "Inactivo"}
                    </button>
                  </div>
                </div>

                {isEditingSchedule && (
                  <div className="pt-4 border-t border-white/[0.08] space-y-2.5">
                    <p className="text-xs font-medium text-[#dfbe7a]">
                      Horario semanal de {barber.displayName}
                    </p>
                    {days.map((d) => (
                      <div
                        key={d.dayOfWeek}
                        className="grid grid-cols-12 items-center gap-2 text-xs"
                      >
                        <label className="col-span-4 flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={d.isWorking}
                            onChange={(e) =>
                              setDays((prev) =>
                                prev.map((x) =>
                                  x.dayOfWeek === d.dayOfWeek
                                    ? { ...x, isWorking: e.target.checked }
                                    : x,
                                ),
                              )
                            }
                            className="accent-[#c9a45c]"
                          />
                          <span className={d.isWorking ? "text-[#f4f1ea]" : "text-[#a19d94]"}>
                            {DAY_NAMES[d.dayOfWeek]}
                          </span>
                        </label>
                        <input
                          type="time"
                          disabled={!d.isWorking}
                          value={d.startTime}
                          onChange={(e) =>
                            setDays((prev) =>
                              prev.map((x) =>
                                x.dayOfWeek === d.dayOfWeek
                                  ? { ...x, startTime: e.target.value }
                                  : x,
                              ),
                            )
                          }
                          className="col-span-4 input-dark rounded px-2 py-1 text-xs disabled:opacity-40"
                        />
                        <input
                          type="time"
                          disabled={!d.isWorking}
                          value={d.endTime}
                          onChange={(e) =>
                            setDays((prev) =>
                              prev.map((x) =>
                                x.dayOfWeek === d.dayOfWeek
                                  ? { ...x, endTime: e.target.value }
                                  : x,
                              ),
                            )
                          }
                          className="col-span-4 input-dark rounded px-2 py-1 text-xs disabled:opacity-40"
                        />
                      </div>
                    ))}
                    <div className="flex gap-2 pt-2">
                      <button
                        type="button"
                        disabled={savingSchedule}
                        onClick={handleSaveSchedule}
                        className="btn-gold px-3.5 py-1.5 rounded text-xs flex items-center gap-1"
                      >
                        <Check className="h-3.5 w-3.5" />
                        {savingSchedule ? "Guardando..." : "Guardar horario"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setScheduleBarberId(null)}
                        className="btn-ghost px-3 py-1.5 rounded text-xs"
                      >
                        Cerrar
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <form onSubmit={handleCreateBarber} className="lg:col-span-5 surface-card rounded-xl p-6 space-y-4 h-fit">
          <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
            <Plus className="h-4 w-4 text-[#c9a45c]" />
            Agregar barbero
          </h3>
          <div>
            <label className="block text-xs text-[#a19d94] mb-1">Nombre artístico</label>
            <input
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Ej. Andrés León"
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-[#a19d94] mb-1">Especialidad</label>
            <input
              required
              value={newSpecialty}
              onChange={(e) => setNewSpecialty(e.target.value)}
              placeholder="Ej. Navaja clásica y barba"
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-[#a19d94] mb-1">Comisión (%)</label>
            <input
              type="number"
              min={0}
              max={100}
              value={newCommission}
              onChange={(e) => setNewCommission(Number(e.target.value))}
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
          </div>
          <button type="submit" className="btn-gold w-full py-2.5 rounded-md text-sm">
            Registrar barbero
          </button>
        </form>
      </div>
    </div>
  );
}
