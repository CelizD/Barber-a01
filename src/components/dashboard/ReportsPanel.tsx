"use client";

import { useState } from "react";
import { BarChart3, Star, TrendingUp, UserCheck, UserX } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import type { BusinessReport, ReportPeriod } from "@/modules/analytics/service";

interface Props {
  currency: string;
  locale: string;
  initialReport: BusinessReport;
}

export function ReportsPanel({ currency, locale, initialReport }: Props) {
  const [period, setPeriod] = useState<ReportPeriod>(initialReport.period);
  const [report, setReport] = useState<BusinessReport>(initialReport);
  const [loading, setLoading] = useState(false);

  async function switchPeriod(next: ReportPeriod) {
    setPeriod(next);
    setLoading(true);
    try {
      const res = await fetch(`/api/reports?period=${next}`);
      if (res.ok) {
        const data = await res.json();
        setReport(data.report);
      }
    } finally {
      setLoading(false);
    }
  }

  const maxServiceRevenue = Math.max(
    1,
    ...report.topServices.map((s) => s.revenueCents),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-serif text-2xl font-semibold flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-[#c9a45c]" />
            Reportes Ejecutivos
          </h2>
          <p className="text-xs text-[#a19d94]">
            Ventas por periodo, servicios más vendidos, rendimiento por barbero, no-shows y retención.
          </p>
        </div>
        <div className="flex gap-1.5">
          {(
            [
              { id: "day", label: "Hoy" },
              { id: "week", label: "7 días" },
              { id: "month", label: "30 días" },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => switchPeriod(p.id)}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium ${
                period === p.id ? "bg-[#c9a45c] text-[#09090b] font-semibold" : "btn-ghost"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {loading && <p className="text-xs text-[#a19d94]">Actualizando métricas...</p>}

      {/* Executive KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="surface-card rounded-lg p-5">
          <div className="flex items-center justify-between text-xs text-[#a19d94]">
            <span>Ventas del periodo</span>
            <TrendingUp className="h-4 w-4 text-[#c9a45c]" />
          </div>
          <p className="font-serif text-3xl font-semibold text-[#c9a45c] mt-1">
            {formatCurrency(report.sales.totalRevenueCents, currency, locale)}
          </p>
          <p className="text-[11px] text-[#a19d94] mt-1">
            {report.sales.salesCount} tickets · Propinas:{" "}
            {formatCurrency(report.sales.tipsTotalCents, currency, locale)}
          </p>
        </div>

        <div className="surface-card rounded-lg p-5">
          <div className="flex items-center justify-between text-xs text-[#a19d94]">
            <span>Tasa de No-Shows</span>
            <UserX className="h-4 w-4 text-amber-400" />
          </div>
          <p className="font-serif text-3xl font-semibold mt-1">
            {report.noShows.noShowRatePercent}%
          </p>
          <p className="text-[11px] text-[#a19d94] mt-1">
            {report.noShows.noShowCount} ausencias / {report.noShows.completedCount} completadas
          </p>
        </div>

        <div className="surface-card rounded-lg p-5">
          <div className="flex items-center justify-between text-xs text-[#a19d94]">
            <span>Clientes Recurrentes</span>
            <UserCheck className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="font-serif text-3xl font-semibold mt-1">
            {report.clientsMix.returningSharePercent}%
          </p>
          <p className="text-[11px] text-[#a19d94] mt-1">
            {report.clientsMix.returningClientsCount} recurrentes vs.{" "}
            {report.clientsMix.newClientsCount} nuevos
          </p>
        </div>

        <div className="surface-card rounded-lg p-5">
          <p className="text-xs text-[#a19d94]">Desglose de pago</p>
          <div className="mt-2 space-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-[#a19d94]">Tarjeta</span>
              <span>{formatCurrency(report.sales.byPaymentMethod.CARD, currency, locale)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#a19d94]">Efectivo</span>
              <span>{formatCurrency(report.sales.byPaymentMethod.CASH, currency, locale)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#a19d94]">Enlace</span>
              <span>
                {formatCurrency(report.sales.byPaymentMethod.PAYMENT_LINK, currency, locale)}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Top Services */}
        <section className="lg:col-span-5 surface-card rounded-xl p-6 space-y-4">
          <h3 className="font-serif text-xl font-semibold">Servicios Más Vendidos</h3>
          {report.topServices.length === 0 ? (
            <p className="text-xs text-[#a19d94]">Sin citas registradas en este periodo.</p>
          ) : (
            <div className="space-y-3.5">
              {report.topServices.map((svc) => {
                const widthPct = Math.max(8, Math.round((svc.revenueCents / maxServiceRevenue) * 100));
                return (
                  <div key={svc.serviceId} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="font-medium text-[#f4f1ea]">{svc.serviceName}</span>
                      <span className="text-[#c9a45c]">
                        {svc.bookingsCount} citas ·{" "}
                        {formatCurrency(svc.revenueCents, currency, locale)}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                      <div
                        className="h-full bg-[#c9a45c] rounded-full"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Barber Performance */}
        <section className="lg:col-span-7 surface-card rounded-xl p-6">
          <h3 className="font-serif text-xl font-semibold mb-4">
            Rendimiento por Barbero (Ranking y Calificación)
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-[#a19d94] border-b border-white/[0.08]">
                <tr>
                  <th className="py-2 px-2">#</th>
                  <th className="py-2 px-2">Barbero</th>
                  <th className="py-2 px-2">Rating</th>
                  <th className="py-2 px-2">Servicios</th>
                  <th className="py-2 px-2">Ingresos</th>
                  <th className="py-2 px-2">Propinas</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {report.barberPerformance.map((b, idx) => (
                  <tr key={b.barberId}>
                    <td className="py-2.5 px-2 font-semibold text-[#c9a45c]">#{idx + 1}</td>
                    <td className="py-2.5 px-2 font-medium text-[#f4f1ea]">{b.displayName}</td>
                    <td className="py-2.5 px-2 text-[#dfbe7a] flex items-center gap-1">
                      <Star className="h-3.5 w-3.5 fill-[#c9a45c] text-[#c9a45c]" />
                      {b.averageRating > 0 ? b.averageRating.toFixed(1) : "—"}
                    </td>
                    <td className="py-2.5 px-2">{b.servicesCount}</td>
                    <td className="py-2.5 px-2">
                      {formatCurrency(b.revenueCents, currency, locale)}
                    </td>
                    <td className="py-2.5 px-2 text-[#c9a45c]">
                      {formatCurrency(b.tipsCents, currency, locale)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
