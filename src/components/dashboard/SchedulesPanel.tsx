"use client";

import { useEffect, useState } from "react";
import { CalendarClock, Check, Clock, Scissors, Sparkles } from "lucide-react";
import type { BarberItem } from "./BarbersPanel";

interface OpeningDay {
  dayOfWeek: number; // 0 = Dom ... 6 = Sáb
  openTime: string;
  closeTime: string;
  isOpen: boolean;
}

interface BarberDay {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  isWorking: boolean;
}

const DAY_NAMES = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
const DISPLAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Lunes -> Domingo

function defaultOpeningDays(): OpeningDay[] {
  return Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    openTime: "09:00",
    closeTime: "20:00",
    isOpen: dayOfWeek !== 0,
  }));
}

function defaultBarberDays(): BarberDay[] {
  return Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    startTime: "09:00",
    endTime: "20:00",
    isWorking: dayOfWeek !== 0,
  }));
}

interface Props {
  barbers: BarberItem[];
}

export function SchedulesPanel({ barbers }: Props) {
  const [shopDays, setShopDays] = useState<OpeningDay[]>(defaultOpeningDays());
  const [summary, setSummary] = useState<string>("Lun–Sáb 09:00–20:00 · Dom Cerrado");
  const [applyToBarbers, setApplyToBarbers] = useState(true);
  const [loadingShop, setLoadingShop] = useState(true);
  const [savingShop, setSavingShop] = useState(false);

  // Individual barber schedule editor
  const [selectedBarberId, setSelectedBarberId] = useState<string>(barbers[0]?.id ?? "");
  const [barberDays, setBarberDays] = useState<BarberDay[]>(defaultBarberDays());
  const [loadingBarber, setLoadingBarber] = useState(false);
  const [savingBarber, setSavingBarber] = useState(false);

  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadShopSchedule() {
      try {
        const res = await fetch("/api/tenant/schedules");
        if (active && res.ok) {
          const data = await res.json();
          if (Array.isArray(data.days) && data.days.length === 7) {
            setShopDays(data.days);
          }
          if (typeof data.summary === "string") {
            setSummary(data.summary);
          }
        }
      } finally {
        if (active) setLoadingShop(false);
      }
    }
    void loadShopSchedule();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedBarberId) return;
    let active = true;
    async function loadBarberSchedule() {
      setLoadingBarber(true);
      try {
        const res = await fetch(`/api/barbers/${selectedBarberId}/schedule`);
        if (active && res.ok) {
          const data = await res.json();
          if (Array.isArray(data.days) && data.days.length === 7) {
            setBarberDays(data.days);
          } else {
            setBarberDays(defaultBarberDays());
          }
        }
      } finally {
        if (active) setLoadingBarber(false);
      }
    }
    void loadBarberSchedule();
    return () => {
      active = false;
    };
  }, [selectedBarberId]);

  function applyPreset(preset: "mon-sat" | "mon-sun" | "mon-fri") {
    setShopDays(
      Array.from({ length: 7 }, (_, dayOfWeek) => {
        if (preset === "mon-sat") {
          return { dayOfWeek, openTime: "09:00", closeTime: "20:00", isOpen: dayOfWeek !== 0 };
        }
        if (preset === "mon-sun") {
          return { dayOfWeek, openTime: "10:00", closeTime: "21:00", isOpen: true };
        }
        return {
          dayOfWeek,
          openTime: "09:00",
          closeTime: "19:00",
          isOpen: dayOfWeek >= 1 && dayOfWeek <= 5,
        };
      }),
    );
  }

  async function handleSaveShopSchedule() {
    setSavingShop(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/tenant/schedules", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days: shopDays, applyToBarbers }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error ?? "No se pudo guardar el horario de apertura.");
        return;
      }
      if (Array.isArray(data.days)) setShopDays(data.days);
      if (typeof data.summary === "string") setSummary(data.summary);

      // Refresh selected barber view if synced
      if (applyToBarbers && selectedBarberId) {
        setBarberDays(
          shopDays.map((d) => ({
            dayOfWeek: d.dayOfWeek,
            startTime: d.openTime,
            endTime: d.closeTime,
            isWorking: d.isOpen,
          })),
        );
      }

      setFeedback(
        applyToBarbers
          ? `Horario de apertura guardado y aplicado a ${data.syncedBarbersCount ?? 0} barbero(s) activo(s).`
          : "Horario general de apertura de la barbería guardado.",
      );
    } finally {
      setSavingShop(false);
    }
  }

  async function handleSaveBarberSchedule() {
    if (!selectedBarberId) return;
    setSavingBarber(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/barbers/${selectedBarberId}/schedule`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days: barberDays }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error ?? "No se pudo guardar el horario del barbero.");
        return;
      }
      const barberName = barbers.find((b) => b.id === selectedBarberId)?.displayName ?? "el barbero";
      setFeedback(`Horario individual de ${barberName} actualizado.`);
    } finally {
      setSavingBarber(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="pb-4 border-b border-white/[0.09] flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-[-0.025em] text-[#f5f5f7]">
            Horarios de apertura y turnos
          </h2>
          <p className="text-xs text-[#86868b] mt-1">
            Define los días y horas en los que tu barbería está abierta al público y ajusta turnos individuales por barbero.
          </p>
        </div>
        <div className="inline-flex items-center gap-2 rounded-full border border-[#d4b06a]/30 bg-[#d4b06a]/[0.07] px-3.5 py-1.5 text-xs text-[#e6c88a]">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          <span>{summary}</span>
        </div>
      </div>

      {feedback && (
        <div className="border-y border-[#d4b06a]/35 bg-[#d4b06a]/[0.07] px-4 py-2.5 text-xs text-[#e6c88a]">
          {feedback}
        </div>
      )}
      {errorMsg && (
        <div className="border-y border-red-500/35 bg-red-500/[0.08] px-4 py-2.5 text-xs text-red-300">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* SECTION 1: BARBERSHOP OPENING HOURS */}
        <section className="lg:col-span-7 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-[#f5f5f7] flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-[#d4b06a]" />
                Horario general de la barbería
              </h3>
              <p className="text-xs text-[#86868b] mt-0.5">
                Se muestra en tu página pública de citas y sirve de base para tus barberos.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => applyPreset("mon-sat")}
                className="btn-ghost px-2.5 py-1 rounded-full text-[11px] inline-flex items-center gap-1"
              >
                <Sparkles className="h-3 w-3 text-[#d4b06a]" />
                L–S 09–20
              </button>
              <button
                type="button"
                onClick={() => applyPreset("mon-sun")}
                className="btn-ghost px-2.5 py-1 rounded-full text-[11px]"
              >
                L–D 10–21
              </button>
              <button
                type="button"
                onClick={() => applyPreset("mon-fri")}
                className="btn-ghost px-2.5 py-1 rounded-full text-[11px]"
              >
                L–V 09–19
              </button>
            </div>
          </div>

          {loadingShop ? (
            <p className="text-xs text-[#86868b] py-6">Cargando horarios de la barbería...</p>
          ) : (
            <div className="divide-y divide-white/[0.08] border-y border-white/[0.09]">
              {DISPLAY_ORDER.map((dow) => {
                const day = shopDays.find((d) => d.dayOfWeek === dow) ?? {
                  dayOfWeek: dow,
                  openTime: "09:00",
                  closeTime: "20:00",
                  isOpen: dow !== 0,
                };
                return (
                  <div
                    key={dow}
                    className="py-3 grid grid-cols-12 items-center gap-3 text-xs sm:text-sm"
                  >
                    <label className="col-span-4 flex items-center gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={day.isOpen}
                        onChange={(e) =>
                          setShopDays((prev) =>
                            prev.map((x) =>
                              x.dayOfWeek === dow ? { ...x, isOpen: e.target.checked } : x,
                            ),
                          )
                        }
                        className="accent-[#d4b06a] h-4 w-4"
                      />
                      <span className={day.isOpen ? "text-[#f5f5f7] font-medium" : "text-[#86868b]"}>
                        {DAY_NAMES[dow]}
                      </span>
                    </label>

                    <div className="col-span-3">
                      <span
                        className={`text-[11px] px-2 py-0.5 rounded-full border ${
                          day.isOpen
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                            : "border-white/10 text-[#86868b]"
                        }`}
                      >
                        {day.isOpen ? "Abierto" : "Cerrado"}
                      </span>
                    </div>

                    <div className="col-span-5 flex items-center gap-2">
                      <input
                        type="time"
                        disabled={!day.isOpen}
                        value={day.openTime}
                        onChange={(e) =>
                          setShopDays((prev) =>
                            prev.map((x) =>
                              x.dayOfWeek === dow ? { ...x, openTime: e.target.value } : x,
                            ),
                          )
                        }
                        className="input-dark w-full rounded-lg px-2.5 py-1.5 text-xs disabled:opacity-35"
                      />
                      <span className="text-[#86868b] text-xs">a</span>
                      <input
                        type="time"
                        disabled={!day.isOpen}
                        value={day.closeTime}
                        onChange={(e) =>
                          setShopDays((prev) =>
                            prev.map((x) =>
                              x.dayOfWeek === dow ? { ...x, closeTime: e.target.value } : x,
                            ),
                          )
                        }
                        className="input-dark w-full rounded-lg px-2.5 py-1.5 text-xs disabled:opacity-35"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <label className="flex items-center gap-2.5 text-xs text-[#f5f5f7] cursor-pointer">
            <input
              type="checkbox"
              checked={applyToBarbers}
              onChange={(e) => setApplyToBarbers(e.target.checked)}
              className="accent-[#d4b06a] h-4 w-4"
            />
            <span>
              Aplicar este horario automáticamente a todos los barberos activos ({barbers.filter((b) => b.isActive).length})
            </span>
          </label>

          <button
            type="button"
            disabled={savingShop}
            onClick={handleSaveShopSchedule}
            className="btn-gold px-6 py-2.5 rounded-full text-sm inline-flex items-center gap-2 disabled:opacity-50"
          >
            <Check className="h-4 w-4" />
            {savingShop ? "Guardando horarios..." : "Guardar horario de la barbería"}
          </button>
        </section>

        {/* SECTION 2: PER-BARBER OVERRIDE */}
        <section className="lg:col-span-5 lg:border-l lg:border-white/[0.09] lg:pl-8 space-y-5">
          <div>
            <h3 className="text-base font-semibold text-[#f5f5f7] flex items-center gap-2">
              <Scissors className="h-4 w-4 text-[#d4b06a]" />
              Turno individual por barbero
            </h3>
            <p className="text-xs text-[#86868b] mt-0.5">
              Personaliza días o turnos distintos para un barbero específico sin afectar al resto.
            </p>
          </div>

          {barbers.length === 0 ? (
            <p className="text-xs text-[#86868b] py-6 border-y border-white/[0.08]">
              Agrega al menos un barbero en <strong>Equipo (Barberos y Recepción)</strong> para personalizar turnos individuales.
            </p>
          ) : (
            <>
              <div>
                <label className="block text-xs text-[#86868b] mb-1.5">Seleccionar barbero</label>
                <select
                  value={selectedBarberId}
                  onChange={(e) => setSelectedBarberId(e.target.value)}
                  className="input-dark w-full rounded-lg px-3 py-2 text-sm"
                >
                  {barbers.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.displayName} {b.isActive ? "" : "(Inactivo)"}
                    </option>
                  ))}
                </select>
              </div>

              {loadingBarber ? (
                <p className="text-xs text-[#86868b] py-4">Cargando turno del barbero...</p>
              ) : (
                <div className="divide-y divide-white/[0.08] border-y border-white/[0.09]">
                  {DISPLAY_ORDER.map((dow) => {
                    const d = barberDays.find((x) => x.dayOfWeek === dow) ?? {
                      dayOfWeek: dow,
                      startTime: "09:00",
                      endTime: "20:00",
                      isWorking: dow !== 0,
                    };
                    return (
                      <div key={dow} className="py-2.5 grid grid-cols-12 items-center gap-2 text-xs">
                        <label className="col-span-4 flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={d.isWorking}
                            onChange={(e) =>
                              setBarberDays((prev) =>
                                prev.map((x) =>
                                  x.dayOfWeek === dow ? { ...x, isWorking: e.target.checked } : x,
                                ),
                              )
                            }
                            className="accent-[#d4b06a]"
                          />
                          <span className={d.isWorking ? "text-[#f5f5f7]" : "text-[#86868b]"}>
                            {DAY_NAMES[dow]}
                          </span>
                        </label>
                        <input
                          type="time"
                          disabled={!d.isWorking}
                          value={d.startTime}
                          onChange={(e) =>
                            setBarberDays((prev) =>
                              prev.map((x) =>
                                x.dayOfWeek === dow ? { ...x, startTime: e.target.value } : x,
                              ),
                            )
                          }
                          className="col-span-4 input-dark rounded px-2 py-1 text-xs disabled:opacity-35"
                        />
                        <input
                          type="time"
                          disabled={!d.isWorking}
                          value={d.endTime}
                          onChange={(e) =>
                            setBarberDays((prev) =>
                              prev.map((x) =>
                                x.dayOfWeek === dow ? { ...x, endTime: e.target.value } : x,
                              ),
                            )
                          }
                          className="col-span-4 input-dark rounded px-2 py-1 text-xs disabled:opacity-35"
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              <button
                type="button"
                disabled={savingBarber}
                onClick={handleSaveBarberSchedule}
                className="btn-ghost w-full py-2.5 rounded-full text-xs font-medium text-[#e6c88a] border border-[#d4b06a]/30 hover:bg-[#d4b06a]/10 disabled:opacity-50"
              >
                {savingBarber ? "Guardando turno..." : "Guardar turno individual"}
              </button>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
