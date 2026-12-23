"use client";

import { useState } from "react";
import { Wallet } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import type { BarberPayrollRow, PayrollPeriod } from "@/modules/payroll/service";

interface PayoutRow {
  id: string;
  barberName: string;
  servicesCount: number;
  commissionCents: number;
  tipsCents: number;
  totalPayoutCents: number;
  status: string;
  paidAt: string;
}

interface Props {
  currency: string;
  locale: string;
  initialRows: BarberPayrollRow[];
  initialPayouts: PayoutRow[];
}

export function PayrollPanel({ currency, locale, initialRows, initialPayouts }: Props) {
  const [period, setPeriod] = useState<PayrollPeriod>("month");
  const [rows, setRows] = useState(initialRows);
  const [payouts, setPayouts] = useState(initialPayouts);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);

  async function loadPeriod(nextPeriod: PayrollPeriod) {
    setLoading(true);
    try {
      const res = await fetch(`/api/payroll?period=${nextPeriod}`, { cache: "no-store" });
      if (!res.ok) throw new Error("REPORT_UNAVAILABLE");
      const data = await res.json();
      setPeriod(nextPeriod);
      setRows(data.report?.rows ?? []);
      setPayouts(data.payouts ?? []);
    } catch {
      setRows([]);
      setFeedback("No se pudo actualizar el reporte. Intenta nuevamente.");
    } finally { setLoading(false); }
  }

  async function handlePayBarber(row: BarberPayrollRow) {
    if (busy || loading || !row.payoutStart || !row.payoutEnd) return;
    setBusy(true);
    try {
      setFeedback(null);
      const res = await fetch("/api/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ barberId: row.barberId, period, expectedStart: row.payoutStart,
          expectedEnd: row.payoutEnd, expectedAmountCents: row.totalPayoutCents }),
      });
      if (res.ok) setFeedback(`Liquidación registrada para ${row.displayName}.`);
      else {
        const data = await res.json().catch(() => ({}));
        setFeedback(data.error ?? "No se registró la liquidación.");
      }
      await loadPeriod(period);
    } catch {
      setRows([]);
      setFeedback("No se pudo confirmar la liquidación. Actualiza antes de reintentar.");
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-6">
      <section className="surface-card rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
          <div>
            <h2 className="font-serif text-2xl font-semibold flex items-center gap-2">
              <Wallet className="h-5 w-5 text-[#c9a45c]" />
              Comisiones y Reparto de Propinas
            </h2>
            <p className="text-xs text-[#a19d94]">
              Pendientes desde la última liquidación; el período elegido aplica al primer pago.
            </p>
          </div>
          <select
            value={period}
            disabled={busy || loading}
            onChange={(e) => loadPeriod(e.target.value as PayrollPeriod)}
            className="input-dark rounded-md px-3 py-1.5 text-xs"
          >
            <option value="week">Última semana</option>
            <option value="month">Último mes</option>
            <option value="all">Histórico</option>
          </select>
          <button type="button" className="input-dark rounded-md px-3 py-1.5 text-xs" disabled={busy || loading} onClick={() => loadPeriod(period)}>Actualizar</button>
        </div>

        {feedback && (
          <div className="mb-4 rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2 text-xs text-[#dfbe7a]">
            {feedback}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-[#a19d94] border-b border-white/[0.08]">
              <tr>
                <th className="py-2.5 px-3">Barbero</th>
                <th className="py-2.5 px-3">Tasa</th>
                <th className="py-2.5 px-3">Ventas</th>
                <th className="py-2.5 px-3">Servicios</th>
                <th className="py-2.5 px-3">Comisión</th>
                <th className="py-2.5 px-3">Propinas</th>
                <th className="py-2.5 px-3">Total a Pagar</th>
                <th className="py-2.5 px-3">Acción</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {rows.map((r) => (
                <tr key={r.barberId}>
                  <td className="py-3 px-3 font-medium text-[#f4f1ea]">{r.displayName}{r.payoutStart && r.payoutEnd && <div className="text-xs text-[#a19d94]">{new Date(r.payoutStart).toLocaleDateString(locale)} – {new Date(r.payoutEnd).toLocaleDateString(locale)}</div>}</td>
                  <td className="py-3 px-3 text-xs text-[#a19d94]">{r.commissionRate}%</td>
                  <td className="py-3 px-3">{r.salesCount}</td>
                  <td className="py-3 px-3">
                    {formatCurrency(r.serviceRevenueCents, currency, locale)}
                  </td>
                  <td className="py-3 px-3">
                    {formatCurrency(r.commissionCents, currency, locale)}
                  </td>
                  <td className="py-3 px-3 text-[#dfbe7a]">
                    {formatCurrency(r.tipsCents, currency, locale)}
                  </td>
                  <td className="py-3 px-3 font-semibold text-[#c9a45c]">
                    {formatCurrency(r.totalPayoutCents, currency, locale)}
                  </td>
                  <td className="py-3 px-3">
                    <button
                      type="button"
                      disabled={busy || loading || r.totalPayoutCents <= 0 || !r.payoutStart || !r.payoutEnd}
                      onClick={() => handlePayBarber(r)}
                      className="btn-gold px-3 py-1.5 rounded text-xs"
                    >
                      Liquidar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {payouts.length > 0 && (
        <section className="surface-card rounded-xl p-6">
          <h3 className="font-serif text-xl font-semibold mb-4">Historial de Pagos de Nómina</h3>
          <div className="divide-y divide-white/[0.06] text-xs">
            {payouts.map((p) => (
              <div key={p.id} className="py-3 flex items-center justify-between gap-4">
                <div>
                  <span className="font-medium text-[#f4f1ea]">{p.barberName}</span>
                  <span className="text-[#a19d94] ml-2">
                    {new Date(p.paidAt).toLocaleString(locale)} · {p.servicesCount} ventas
                  </span>
                </div>
                <span className="font-semibold text-[#c9a45c]">
                  {formatCurrency(p.totalPayoutCents, currency, locale)}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
