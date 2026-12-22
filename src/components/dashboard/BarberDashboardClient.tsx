"use client";

import type { TenantPermission } from "@/lib/security/tenant-permissions";
import { useEffect, useState } from "react";
import { CalendarDays, CalendarOff, Star, Wallet } from "lucide-react";
import { useDashboardMobileNav } from "./DashboardShell";
import { permittedNavigation } from "@/lib/dashboard-navigation";
import { formatCurrency } from "@/lib/format";
import type { BarberRankingRow } from "@/modules/reviews/service";

const BARBER_MODULES = [{ title: "Mi trabajo", items: [
    { id: "agenda", label: "Agenda personal", icon: <CalendarDays className="size-4" /> },
    { id: "earnings", label: "Comisiones y rendimiento", icon: <Wallet className="size-4" /> },
    { id: "blocks", label: "Disponibilidad", icon: <CalendarOff className="size-4" /> },
  ] }];

interface Props {
  permissions: TenantPermission[];
  barber: {
    id: string;
    displayName: string;
    specialty: string;
    commissionRate: number;
  };
  currency: string;
  locale: string;
  initialAppointments: {
    id: string;
    startsAt: string;
    status: string;
    priceCents: number;
    tipCents: number;
    clientName: string;
    clientPhone: string;
    serviceName: string;
  }[];
  ranking: BarberRankingRow | null;
  rankPosition: number;
}

export function BarberDashboardClient({
  barber,
  permissions,
  currency,
  locale,
  initialAppointments,
  ranking,
  rankPosition,
}: Props) {
  const { setMobileNav } = useDashboardMobileNav();
  const [selected, setSelected] = useState<TenantPermission>("agenda");
  const groups = permittedNavigation(BARBER_MODULES, id => permissions.includes(id as TenantPermission));
  const tab = groups.flatMap(group => group.items).some(item => item.id === selected)
    ? selected : groups[0]?.items[0]?.id;
  useEffect(() => {
    const authorized = permittedNavigation(BARBER_MODULES, id => permissions.includes(id as TenantPermission));
    setMobileNav({ groups: authorized, activeId: tab ?? "", onSelect: id => {
      if (authorized.some(group => group.items.some(item => item.id === id))) setSelected(id as TenantPermission);
    } });
    return () => setMobileNav(null);
  }, [permissions, tab, setMobileNav]);
  const [appointments, setAppointments] = useState(initialAppointments);
  const [blockDate, setBlockDate] = useState("");
  const [blockReason, setBlockReason] = useState("Día libre personal");
  const [message, setMessage] = useState<string | null>(null);

  async function updateStatus(id: string, status: string) {
    const res = await fetch(`/api/appointments/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      setAppointments((prev) => prev.map((a) => (a.id === id ? { ...a, status } : a)));
      setMessage(`Cita marcada como ${status}.`);
    } else setMessage("No fue posible actualizar la cita. Comprueba tus permisos.");
  }

  async function createAllDayBlock(e: React.FormEvent) {
    e.preventDefault();
    if (!blockDate) return;
    const startsAt = new Date(`${blockDate}T00:00:00.000Z`).toISOString();
    const endsAt = new Date(`${blockDate}T23:59:59.000Z`).toISOString();
    const res = await fetch(`/api/barbers/${barber.id}/blocks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ startsAt, endsAt, reason: blockReason, isAllDay: true }),
    });
    if (res.ok) {
      setBlockDate("");
      setMessage("Bloqueo de agenda registrado correctamente.");
    } else setMessage("No fue posible bloquear la agenda. Comprueba tus permisos.");
  }

  return (
    <div className="space-y-6">
      {tab === "earnings" && <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="surface-card rounded-lg p-5">
          <p className="text-xs text-[#a19d94]">Posición en Ranking</p>
          <p className="font-serif text-3xl font-semibold text-[#c9a45c] mt-1">
            #{rankPosition || "—"}
          </p>
        </div>
        <div className="surface-card rounded-lg p-5">
          <p className="text-xs text-[#a19d94]">Calificación Promedio</p>
          <p className="font-serif text-3xl font-semibold mt-1 flex items-center gap-1.5">
            <Star className="h-5 w-5 fill-[#c9a45c] text-[#c9a45c]" />
            {ranking && ranking.averageRating > 0 ? ranking.averageRating.toFixed(2) : "—"}
          </p>
        </div>
        <div className="surface-card rounded-lg p-5">
          <p className="text-xs text-[#a19d94]">Comisión Estimada ({barber.commissionRate}%)</p>
          <p className="font-serif text-3xl font-semibold mt-1">
            {formatCurrency(
              Math.round(((ranking?.revenueCents ?? 0) * barber.commissionRate) / 100),
              currency,
              locale,
            )}
          </p>
        </div>
        <div className="surface-card rounded-lg p-5">
          <p className="text-xs text-[#a19d94]">Propinas Acumuladas</p>
          <p className="font-serif text-3xl font-semibold text-[#dfbe7a] mt-1">
            {formatCurrency(ranking?.tipsCents ?? 0, currency, locale)}
          </p>
        </div>
      </div>}
      {!permissions.some(p => ["agenda", "earnings", "blocks"].includes(p)) && <p className="surface-card rounded-xl p-5">No tienes módulos del panel habilitados. Consulta al propietario.</p>}

      {message && (
        <div role="status" className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2.5 text-xs text-[#dfbe7a]">
          {message}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {tab === "agenda" && <section className="lg:col-span-12 surface-card rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-white/[0.08]">
            <h2 className="font-serif text-xl font-semibold">Mi Agenda Personal</h2>
          </div>
          <div className="divide-y divide-white/[0.06]">
            {appointments.map((appt) => (
              <div
                key={appt.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div>
                  <p className="text-sm font-medium text-[#f4f1ea]">
                    {appt.clientName} · <span className="text-[#c9a45c]">{appt.serviceName}</span>
                  </p>
                  <p className="text-xs text-[#a19d94] mt-0.5">
                    {new Date(appt.startsAt).toLocaleString(locale)} · {appt.clientPhone}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs px-2 py-1 rounded bg-white/[0.05] border border-white/10">
                    {appt.status}
                  </span>
                  {appt.status !== "COMPLETED" && appt.status !== "CANCELLED" && (
                    <button
                      type="button"
                      onClick={() => updateStatus(appt.id, "COMPLETED")}
                      className="btn-gold px-3 py-1 rounded text-xs"
                    >
                      Completar
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>}

        {tab === "blocks" && <form onSubmit={createAllDayBlock} className="lg:col-span-6 surface-card rounded-xl p-6 space-y-4 h-fit">
          <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
            <CalendarOff className="h-4 w-4 text-[#c9a45c]" />
            Bloquear día libre
          </h3>
          <div>
            <label htmlFor="block-date" className="block text-xs text-[#a19d94] mb-1">Fecha</label>
            <input
              id="block-date"
              type="date"
              required
              value={blockDate}
              min={new Date().toISOString().slice(0, 10)}
              onChange={(e) => setBlockDate(e.target.value)}
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="block-reason" className="block text-xs text-[#a19d94] mb-1">Motivo</label>
            <input
              id="block-reason"
              required
              value={blockReason}
              onChange={(e) => setBlockReason(e.target.value)}
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
          </div>
          <button type="submit" className="btn-gold w-full py-2.5 rounded-md text-sm">
            Guardar bloqueo
          </button>
        </form>}
      </div>
    </div>
  );
}
