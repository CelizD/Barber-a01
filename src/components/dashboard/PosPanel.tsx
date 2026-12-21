"use client";

import { useState } from "react";
import { Banknote, CreditCard, Link2, Receipt, Vault } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import type { DailyCashSummary } from "@/modules/pos/service";
import type { ProductWithAlert } from "@/modules/inventory/service";

interface SaleRow {
  id: string;
  paymentMethod: string;
  paymentStatus: string;
  paymentLinkUrl: string | null;
  depositAppliedCents: number;
  serviceSubtotalCents: number;
  productsSubtotalCents: number;
  tipCents: number;
  totalCents: number;
  commissionCents: number;
  notes: string | null;
  createdAt: string;
  barberName: string | null;
  clientName: string | null;
}

interface ChargeableAppointment {
  id: string;
  clientName: string;
  serviceName: string;
  barberName: string;
  priceCents: number;
  depositCents: number;
  depositStatus: string;
  status: string;
}

interface Props {
  currency: string;
  locale: string;
  initialSummary: DailyCashSummary;
  initialSales: SaleRow[];
  appointments: ChargeableAppointment[];
  barbers: { id: string; displayName: string }[];
  products: ProductWithAlert[];
  onDataChanged: () => void;
}

export function PosPanel({
  currency,
  locale,
  initialSummary,
  initialSales,
  appointments,
  barbers,
  products,
  onDataChanged,
}: Props) {
  const [summary, setSummary] = useState(initialSummary);
  const [sales, setSales] = useState(initialSales);

  const chargeableAppointments = appointments.filter(
    (a) => a.status === "CONFIRMED" || a.status === "PENDING" || a.status === "IN_PROGRESS",
  );

  const [appointmentId, setAppointmentId] = useState<string>("");
  const [barberId, setBarberId] = useState<string>(barbers[0]?.id ?? "");
  const [serviceAmount, setServiceAmount] = useState<string>("0");
  const [selectedProductId, setSelectedProductId] = useState<string>("");
  const [productQty, setProductQty] = useState<number>(1);
  const [tipAmount, setTipAmount] = useState<string>("0");
  const [paymentMethod, setPaymentMethod] = useState<"CASH" | "CARD" | "PAYMENT_LINK">("CARD");
  const [voucherCode, setVoucherCode] = useState("");
  const [voucherPreview, setVoucherPreview] = useState<{
    code: string;
    title: string;
    type: string;
    discountCents: number;
    remainingCredits: number;
    remainingBalanceCents: number;
  } | null>(null);
  const [voucherError, setVoucherError] = useState<string | null>(null);
  const [validatingVoucher, setValidatingVoucher] = useState(false);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [lastLink, setLastLink] = useState<string | null>(null);

  // Cash close state
  const [countedCash, setCountedCash] = useState<string>(
    ((initialSummary.cashTotalCents + initialSummary.cashAdjustmentCents) / 100).toFixed(2),
  );
  const [closeNotes, setCloseNotes] = useState("");
  const [closing, setClosing] = useState(false);

  const selectedAppointment = chargeableAppointments.find((a) => a.id === appointmentId);
  function handleAppointmentChange(id: string) {
    setAppointmentId(id);
    const appt = chargeableAppointments.find((a) => a.id === id);
    if (appt) {
      setServiceAmount((appt.priceCents / 100).toFixed(2));
    }
  }

  async function handleValidateVoucher() {
    if (!voucherCode.trim()) return;
    setValidatingVoucher(true);
    setVoucherError(null);
    setVoucherPreview(null);
    try {
      const selectedProduct = products.find((p) => p.id === selectedProductId);
      const targetAmountCents =
        Math.round(Number(serviceAmount || 0) * 100) +
        (selectedProduct ? selectedProduct.priceCents * Math.max(1, productQty) : 0);

      const res = await fetch("/api/giftcards/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: voucherCode.trim(),
          targetAmountCents,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setVoucherError(data.error ?? "Código no válido");
        return;
      }
      setVoucherPreview(data.validation);
    } finally {
      setValidatingVoucher(false);
    }
  }

  async function handleCheckout(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    setLastLink(null);

    try {
      const serviceSubtotalCents = Math.round(Number(serviceAmount || 0) * 100);
      const tipCents = Math.round(Number(tipAmount || 0) * 100);
      const items = selectedProductId
        ? [{ productId: selectedProductId, quantity: Math.max(1, productQty) }]
        : [];

      const res = await fetch("/api/pos/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appointmentId: appointmentId || null,
          barberId: appointmentId ? null : barberId || null,
          serviceSubtotalCents,
          items,
          tipCents,
          paymentMethod,
          voucherCode: voucherCode.trim() || null,
          notes,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error ?? "Error al registrar cobro");
        return;
      }

      setSummary(data.summary);
      setCountedCash(
        ((data.summary.cashTotalCents + data.summary.cashAdjustmentCents) / 100).toFixed(2),
      );
      if (data.sale.paymentLinkUrl) {
        setLastLink(data.sale.paymentLinkUrl);
      }

      const listRes = await fetch("/api/pos/sales");
      if (listRes.ok) {
        const listData = await listRes.json();
        setSales(listData.sales ?? []);
      }

      setAppointmentId("");
      setSelectedProductId("");
      setProductQty(1);
      setTipAmount("0");
      setVoucherCode("");
      setVoucherPreview(null);
      setVoucherError(null);
      setNotes("");
      setFeedback(
        data.sale.paymentStatus === "PENDING_LINK"
          ? "Enlace generado. Venta pendiente de confirmación del pago."
          : "Cobro registrado, comisión calculada e inventario actualizado.",
      );
      onDataChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleCashClose(e: React.FormEvent) {
    e.preventDefault();
    setClosing(true);
    setFeedback(null);
    try {
      const countedCashCents = Math.round(Number(countedCash || 0) * 100);
      const res = await fetch("/api/pos/close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ countedCashCents, notes: closeNotes }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error ?? "No se pudo cerrar la caja");
        return;
      }
      setSummary(data.summary);
      setCountedCash("0");
      setCloseNotes("");
      const diff = formatCurrency(data.close.discrepancyCents, currency, locale);
      setFeedback(
        `Cierre de caja registrado (${data.close.salesCount} ventas · diferencia: ${diff}).`,
      );
    } finally {
      setClosing(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Shift summary cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="surface-card rounded-lg p-4">
          <p className="text-xs text-[#a19d94]">Total turno ({summary.salesCount})</p>
          <p className="font-serif text-2xl font-semibold text-[#c9a45c] mt-1">
            {formatCurrency(summary.grandTotalCents, currency, locale)}
          </p>
        </div>
        <div className="surface-card rounded-lg p-4">
          <p className="text-xs text-[#a19d94]">Efectivo</p>
          <p className="font-serif text-2xl font-semibold mt-1">
            {formatCurrency(summary.cashTotalCents, currency, locale)}
          </p>
        </div>
        <div className="surface-card rounded-lg p-4">
          <p className="text-xs text-[#a19d94]">Tarjeta</p>
          <p className="font-serif text-2xl font-semibold mt-1">
            {formatCurrency(summary.cardTotalCents, currency, locale)}
          </p>
        </div>
        <div className="surface-card rounded-lg p-4">
          <p className="text-xs text-[#a19d94]">Enlace de pago</p>
          <p className="font-serif text-2xl font-semibold mt-1">
            {formatCurrency(summary.paymentLinkTotalCents, currency, locale)}
          </p>
        </div>
        <div className="surface-card rounded-lg p-4">
          <p className="text-xs text-[#a19d94]">Propinas digitales</p>
          <p className="font-serif text-2xl font-semibold text-[#dfbe7a] mt-1">
            {formatCurrency(summary.tipsTotalCents, currency, locale)}
          </p>
        </div>
      </div>

      {feedback && (
        <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2.5 text-xs text-[#dfbe7a] space-y-1">
          <p>{feedback}</p>
          {lastLink && (
            <p className="font-mono text-[11px] break-all">Enlace generado: {lastLink}</p>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Checkout Form */}
        <form
          onSubmit={handleCheckout}
          className="lg:col-span-7 surface-card rounded-xl p-6 space-y-4"
        >
          <h2 className="font-serif text-2xl font-semibold flex items-center gap-2">
            <Receipt className="h-5 w-5 text-[#c9a45c]" />
            Cobrar cita o venta rápida
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Cita pendiente (opcional)</label>
              <select
                value={appointmentId}
                onChange={(e) => handleAppointmentChange(e.target.value)}
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              >
                <option value="">— Venta directa sin cita —</option>
                {chargeableAppointments.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.clientName} · {a.serviceName} (
                    {formatCurrency(a.priceCents, currency, locale)})
                  </option>
                ))}
              </select>
            </div>

            {!appointmentId && (
              <div>
                <label className="block text-xs text-[#a19d94] mb-1">Barbero asignado</label>
                <select
                  value={barberId}
                  onChange={(e) => setBarberId(e.target.value)}
                  className="input-dark w-full rounded-md px-3 py-2 text-sm"
                >
                  {barbers.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.displayName}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {selectedAppointment && selectedAppointment.depositCents > 0 && (
            <div className="rounded border border-white/10 p-3 text-sm">
              {selectedAppointment.depositStatus === "PAID" ? (
                <>
                  Anticipo registrado:{" "}
                  {formatCurrency(selectedAppointment.depositCents, currency, locale)} · saldo del
                  servicio estimado:{" "}
                  {formatCurrency(
                    selectedAppointment.priceCents - selectedAppointment.depositCents,
                    currency,
                    locale,
                  )}
                  . Se verifica con el proveedor antes de cobrar.
                </>
              ) : (
                <>
                  Anticipo con estado {selectedAppointment.depositStatus}. Concilia antes de cobrar.
                </>
              )}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">
                Subtotal servicio ({currency})
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={serviceAmount}
                readOnly={Boolean(appointmentId)}
                onChange={(e) => setServiceAmount(e.target.value)}
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">
                Propina digital ({currency})
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={tipAmount}
                onChange={(e) => setTipAmount(e.target.value)}
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="sm:col-span-2">
              <label className="block text-xs text-[#a19d94] mb-1">
                Agregar producto de inventario (descuento automático)
              </label>
              <select
                value={selectedProductId}
                onChange={(e) => setSelectedProductId(e.target.value)}
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              >
                <option value="">— Sin producto adicional —</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id} disabled={p.stockQuantity <= 0}>
                    {p.name} ({formatCurrency(p.priceCents, currency, locale)} · Stock:{" "}
                    {p.stockQuantity})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Cantidad</label>
              <input
                type="number"
                min={1}
                max={20}
                value={productQty}
                onChange={(e) => setProductQty(Number(e.target.value))}
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-[#a19d94] mb-1.5">Método de pago</label>
            <div className="grid grid-cols-3 gap-2.5">
              {[
                { id: "CASH", label: "Efectivo", icon: <Banknote className="h-4 w-4" /> },
                { id: "CARD", label: "Tarjeta", icon: <CreditCard className="h-4 w-4" /> },
                { id: "PAYMENT_LINK", label: "Enlace", icon: <Link2 className="h-4 w-4" /> },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPaymentMethod(m.id as "CASH" | "CARD" | "PAYMENT_LINK")}
                  className={`py-2.5 px-3 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 border ${
                    paymentMethod === m.id
                      ? "bg-[#c9a45c] text-[#09090b] border-[#c9a45c] font-semibold"
                      : "btn-ghost text-[#a19d94]"
                  }`}
                >
                  {m.icon}
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-[#111115] p-3 space-y-2">
            <label className="block text-xs text-[#a19d94]">
              Canjear Gift Card o Paquete Prepagado (opcional)
            </label>
            <div className="flex gap-2">
              <input
                value={voucherCode}
                onChange={(e) => {
                  setVoucherCode(e.target.value.toUpperCase());
                  setVoucherPreview(null);
                  setVoucherError(null);
                }}
                placeholder="Ej. GFT-XXXX-XXXX o PKG-XXXX-XXXX"
                className="input-dark flex-1 rounded-md px-3 py-1.5 text-xs font-mono uppercase"
              />
              <button
                type="button"
                onClick={handleValidateVoucher}
                disabled={validatingVoucher || !voucherCode.trim()}
                className="btn-ghost px-3 py-1.5 rounded-md text-xs font-medium"
              >
                {validatingVoucher ? "Validando..." : "Validar"}
              </button>
            </div>
            {voucherError && <p className="text-[11px] text-red-300">{voucherError}</p>}
            {voucherPreview && (
              <p className="text-[11px] text-emerald-300">
                ✓ {voucherPreview.title} — descuento aplicado:{" "}
                <strong>{formatCurrency(voucherPreview.discountCents, currency, locale)}</strong>
                {voucherPreview.type === "PREPAID_PACKAGE"
                  ? ` (quedarán ${Math.max(0, voucherPreview.remainingCredits - 1)} usos)`
                  : ""}
              </p>
            )}
          </div>

          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Nota interna del cobro (opcional)"
            className="input-dark w-full rounded-md px-3 py-2 text-sm"
          />

          <button
            type="submit"
            disabled={busy}
            className="btn-gold w-full py-2.5 rounded-md text-sm"
          >
            {busy ? "Registrando venta..." : "Confirmar cobro"}
          </button>
        </form>

        {/* Cash Register Close */}
        <form
          onSubmit={handleCashClose}
          className="lg:col-span-5 surface-card rounded-xl p-6 space-y-4 h-fit"
        >
          <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
            <Vault className="h-5 w-5 text-[#c9a45c]" />
            Cierre de Caja
          </h3>
          <p className="text-xs text-[#a19d94]">
            Efectivo esperado en cajón:{" "}
            <strong className="text-[#f4f1ea]">
              {formatCurrency(
                summary.cashTotalCents + summary.cashAdjustmentCents,
                currency,
                locale,
              )}
            </strong>
          </p>
          <div className="text-xs space-y-1 text-[#a19d94]">
            <p>
              Ajustes de efectivo: {formatCurrency(summary.cashAdjustmentCents, currency, locale)}
            </p>
            <p>
              Anticipos verificados registrados:{" "}
              {formatCurrency(summary.depositCollectedCents, currency, locale)}
            </p>
            <p>
              Reembolsos electrónicos registrados:{" "}
              {formatCurrency(summary.onlineRefundCents, currency, locale)}
            </p>
          </div>
          <div>
            <label className="block text-xs text-[#a19d94] mb-1">
              Efectivo físico contado ({currency})
            </label>
            <input
              type="number"
              min={0}
              required
              value={countedCash}
              step="0.01"
              onChange={(e) => setCountedCash(e.target.value)}
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
          </div>
          <textarea
            rows={2}
            value={closeNotes}
            onChange={(e) => setCloseNotes(e.target.value)}
            placeholder="Observaciones del corte (opcional)"
            className="input-dark w-full rounded-md px-3 py-2 text-xs"
          />
          <button
            type="submit"
            disabled={closing}
            className="btn-ghost w-full py-2.5 rounded-md text-xs font-semibold border-[#c9a45c]/40 text-[#dfbe7a]"
          >
            {closing ? "Cerrando turno..." : "Ejecutar cierre de caja"}
          </button>
        </form>
      </div>

      {/* Recent Sales Table */}
      <section className="surface-card rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/[0.08]">
          <h3 className="font-serif text-xl font-semibold">Ventas Recientes</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-[#a19d94] border-b border-white/[0.08]">
              <tr>
                <th className="py-3 px-4">Fecha</th>
                <th className="py-3 px-4">Barbero / Cliente</th>
                <th className="py-3 px-4">Método</th>
                <th className="py-3 px-4">Servicio + Prod.</th>
                <th className="py-3 px-4">Propina</th>
                <th className="py-3 px-4">Comisión</th>
                <th className="py-3 px-4">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {sales.map((s) => (
                <tr key={s.id}>
                  <td className="py-3 px-4 text-[#a19d94]">
                    {new Date(s.createdAt).toLocaleString(locale)}
                  </td>
                  <td className="py-3 px-4">
                    <div className="text-[#f4f1ea]">{s.barberName ?? "Venta directa"}</div>
                    <div className="text-[#a19d94]">{s.clientName ?? "Mostrador"}</div>
                  </td>
                  <td className="py-3 px-4">
                    <span className="px-2 py-0.5 rounded bg-white/[0.05] border border-white/10">
                      {s.paymentMethod}
                    </span>
                    {s.paymentStatus === "PENDING_LINK" && (
                      <div className="mt-1 text-amber-300">Pago pendiente</div>
                    )}
                    {s.paymentStatus === "CANCELLED" && (
                      <div className="mt-1 text-[#a19d94]">Cancelada</div>
                    )}
                    {s.paymentStatus === "REFUNDED" && (
                      <div className="mt-1 text-[#a19d94]">Reembolsada</div>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    {formatCurrency(
                      s.serviceSubtotalCents + s.productsSubtotalCents,
                      currency,
                      locale,
                    )}
                  </td>
                  <td className="py-3 px-4 text-[#dfbe7a]">
                    {formatCurrency(s.tipCents, currency, locale)}
                  </td>
                  <td className="py-3 px-4 text-[#a19d94]">
                    {formatCurrency(s.commissionCents, currency, locale)}
                  </td>
                  <td className="py-3 px-4 font-semibold text-[#c9a45c]">
                    {formatCurrency(s.totalCents, currency, locale)}
                    {s.depositAppliedCents > 0 && (
                      <div className="text-xs text-[#a19d94]">
                        Anticipo aplicado: {formatCurrency(s.depositAppliedCents, currency, locale)}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
