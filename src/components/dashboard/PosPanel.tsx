"use client";

import { useEffect, useRef, useState } from "react";
import { ClientSearchSelect } from "./ClientSearchSelect";
import { LoyaltyQrScanner } from "./LoyaltyQrScanner";
import { LoyaltyRedemptionHistory } from "./LoyaltyRedemptionHistory";
import { normalizeRedemptionCode } from "@/modules/loyalty/qr";
import { Banknote, CreditCard, Delete, Link2, Plus, Receipt, ShoppingCart, Trash2, Vault } from "lucide-react";
import type { DailyCashSummary } from "@/modules/pos/service";
import type { ProductWithAlert } from "@/modules/inventory/service";
import { cashBalance, formatPosCurrency as formatCurrency, MAX_POS_CENTS, parsePosAmount } from "@/modules/pos/cash";

interface SaleRow {
  id: string;
  bookingProductOrderId?: string | null;
  bookingProductCheckoutStatus?: string | null;
  bookingProductFulfilled?: boolean;
  bookingProductAppointmentId?: string | null;
  paymentMethod: string;
  paymentStatus: string;
  paymentLinkUrl: string | null;
  depositAppliedCents: number;
  loyaltyDiscountCents:number;
  serviceSubtotalCents: number;
  productsSubtotalCents: number;
  tipCents: number;
  totalCents: number;
  cashReceivedCents: number | null;
  cashChangeCents: number | null;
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
  serviceId: string;
  barberName: string;
  priceCents: number;
  depositCents: number;
  depositStatus: string;
  status: string;
}

interface Props {
  allowBookingRecovery?: boolean;
  tenantId: string;
  cashierUserId: string;
  currency: string;
  locale: string;
  initialSummary: DailyCashSummary;
  initialSales: SaleRow[];
  appointments: ChargeableAppointment[];
  barbers: { id: string; displayName: string }[];
  products: ProductWithAlert[];
  services: { id: string; name: string; priceCents: number; isActive: boolean }[];
  onDataChanged: () => void;
}

export function PosPanel({
  allowBookingRecovery = false,
  tenantId,
  cashierUserId,
  currency,
  locale,
  initialSummary,
  initialSales,
  appointments,
  barbers,
  products,
  services,
  onDataChanged,
}: Props) {
  const [summary, setSummary] = useState(initialSummary);
  const [sales, setSales] = useState(initialSales);
  const [fulfilling, setFulfilling] = useState<string | null>(null);
  const [fulfillmentMessage, setFulfillmentMessage] = useState("");
  const [showBackupReminder, setShowBackupReminder] = useState(false);
  const [backupReminderMessage, setBackupReminderMessage] = useState("Revisa la protección de datos de tu barbería.");

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/pos/close", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) return;
        const data = await response.json();
        if (!controller.signal.aborted && typeof data.backupReminder?.message === "string") {
          setBackupReminderMessage(data.backupReminder.message);
          setShowBackupReminder(true);
        }
      }).catch(() => {});
    return () => controller.abort();
  }, [tenantId]);

  const chargeableAppointments = appointments.filter(
    (a) => a.status === "CONFIRMED" || a.status === "PENDING" || a.status === "IN_PROGRESS",
  );

  const [clientId, setClientId] = useState("");
  const [appointmentId, setAppointmentId] = useState<string>("");
  const [barberId, setBarberId] = useState<string>(barbers[0]?.id ?? "");
  const [serviceAmount, setServiceAmount] = useState<string>("0");
  const [manualServiceId, setManualServiceId] = useState("");
  const [selectedProductId, setSelectedProductId] = useState<string>("");
  const [productQty, setProductQty] = useState<number>(1);
  const [cart, setCart] = useState<{ productId: string; quantity: number }[]>([]);
  const [cashReceived, setCashReceived] = useState("");
  const [lastCash, setLastCash] = useState<{ totalCents: number; receivedCents: number; changeCents: number } | null>(null);
  const [retryPending, setRetryPending] = useState(false);
  const pendingRequest = useRef<string | null>(null);
  const submitting = useRef(false);
  const pendingKey = `barbertheus-pos-pending:${tenantId}:${cashierUserId}`;
  const [tipAmount, setTipAmount] = useState<string>("0");
  const [paymentMethod, setPaymentMethod] = useState<"CASH" | "CARD" | "PAYMENT_LINK">("CASH");
  const [voucherCode, setVoucherCode] = useState("");
  const [loyaltyToken,setLoyaltyToken]=useState("");
  const [loyaltyQuote,setLoyaltyQuote]=useState<{key:string;discountCents:number;rewardName:string;pointsRequired:number;expiresAt:string;kind:string}|null>(null);
  const [validatingLoyalty,setValidatingLoyalty]=useState(false);
  const [quoteExpired,setQuoteExpired]=useState(false);
  const [historyVersion,setHistoryVersion]=useState(0);
  useEffect(()=>{if(!loyaltyQuote)return;const ms=Math.max(0,Date.parse(loyaltyQuote.expiresAt)-Date.now());const t=setTimeout(()=>setQuoteExpired(true),ms);return()=>clearTimeout(t);},[loyaltyQuote]);
  const [voucherPreview, setVoucherPreview] = useState<{
    code: string;
    title: string;
    type: string;
    discountCents: number;
    remainingCredits: number;
    remainingBalanceCents: number;
    quoteKey: string;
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

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(pendingKey);
      if (saved) {
        const request = JSON.parse(saved);
        if (typeof request.checkoutRequestId !== "string" || typeof request.expectedTotalCents !== "number") return;
        pendingRequest.current = saved;
        setRetryPending(true);
        setFeedback("Hay un cobro sin confirmación de esta sesión. Reintenta la solicitud guardada antes de iniciar otra.");
      }
    } catch { /* Session storage may be disabled by browser policy. */ }
  }, [pendingKey]);

  useEffect(() => {
    let active = true;
    fetch("/api/pos/sales", { cache: "no-store" }).then(async (res) => {
      if (!res.ok || !active) return;
      const data = await res.json();
      if (!active) return;
      setSales(data.sales ?? []);
      setSummary(data.summary);
      setCountedCash(((data.summary.cashTotalCents + data.summary.cashAdjustmentCents) / 100).toFixed(2));
    }).catch(() => { /* Initial server-rendered data remains available. */ });
    return () => { active = false; };
  }, [tenantId]);

  function clearPending() {
    pendingRequest.current = null;
    setRetryPending(false);
    try { sessionStorage.removeItem(pendingKey); } catch { /* Storage unavailable. */ }
  }

  const selectedAppointment = chargeableAppointments.find((a) => a.id === appointmentId);
  const manualService = services.find(s => s.id === manualServiceId && s.isActive);
  const serviceId = selectedAppointment?.serviceId ?? manualService?.id ?? null;
  const serviceCents = selectedAppointment?.priceCents ?? manualService?.priceCents ?? parsePosAmount(serviceAmount);
  const tipCents = parsePosAmount(tipAmount);
  const cartRows = cart.map((item) => ({ ...item, product: products.find((p) => p.id === item.productId) }));
  const cartInvalid = cartRows.some((row) => !row.product || row.quantity > row.product.stockQuantity);
  const productsCents = cartRows.reduce((sum, row) => sum + (row.product?.priceCents ?? 0) * row.quantity, 0);
  const gross = (serviceCents ?? 0) + productsCents + (tipCents ?? 0);
  const deposit = selectedAppointment?.depositStatus === "PAID" ? selectedAppointment.depositCents : 0;
  const depositUncertain = Boolean(selectedAppointment && selectedAppointment.depositCents > 0 && selectedAppointment.depositStatus !== "PAID");
  const targetForVoucher = (serviceCents ?? 0) > 0 ? (serviceCents ?? 0) + productsCents : gross;
  const quoteKey = JSON.stringify([voucherCode.trim(), appointmentId, serviceId, targetForVoucher, serviceCents]);
  const activeVoucher = voucherPreview?.quoteKey === quoteKey ? voucherPreview : null;
  const loyaltyKey=JSON.stringify([loyaltyToken.trim(),appointmentId,clientId,serviceCents,paymentMethod,voucherCode]);
  const canValidateLoyalty = Boolean((appointmentId ? selectedAppointment : clientId) &&
    serviceCents && serviceCents > 0 && !selectedAppointment?.depositCents &&
    !voucherCode.trim() && paymentMethod !== "PAYMENT_LINK");
  const activeLoyalty=loyaltyQuote?.key===loyaltyKey&&!quoteExpired&&Date.parse(loyaltyQuote.expiresAt)>Date.now()&&canValidateLoyalty?loyaltyQuote:null;
  // An in-flight quote is only valid for the exact selection that requested it.
  const loyaltyRevision = useRef(0);
  function invalidateLoyalty() {
    loyaltyRevision.current++;
    setLoyaltyQuote(null);
    setQuoteExpired(false);
  }
  const discount = (activeVoucher?.discountCents ?? 0)+(activeLoyalty?.discountCents??0);
  const total = Math.max(0, gross - deposit - discount);
  const received = cashReceived === "" && total === 0 ? 0 : parsePosAmount(cashReceived);
  const zeroPrepaid = Boolean(selectedAppointment && selectedAppointment.priceCents === 0 && selectedAppointment.depositCents === 0 &&
    selectedAppointment.depositStatus === "PAID" && gross === 0 && cart.length === 0 && !voucherCode.trim() && !loyaltyToken.trim() &&
    paymentMethod !== "PAYMENT_LINK" && (received === 0 || paymentMethod === "CARD"));
  const validAmounts = serviceCents !== null && tipCents !== null && (gross > 0 || zeroPrepaid) && (!manualServiceId || Boolean(manualService) || Boolean(selectedAppointment)) && gross <= MAX_POS_CENTS && !cartInvalid && !depositUncertain && (!appointmentId || Boolean(selectedAppointment));
  const balance = received !== null && total <= MAX_POS_CENTS ? cashBalance(total, received) : null;
  const validVoucher = !voucherCode.trim() || (Boolean(activeVoucher) && deposit === 0);
  const ready = !selectedProductId && validAmounts && validVoucher && (!loyaltyToken.trim()||Boolean(activeLoyalty)) && !validatingLoyalty && !validatingVoucher && (paymentMethod !== "CASH" || (balance !== null && balance.shortfallCents === 0));
  const money = (value: number) => formatCurrency(value, currency, locale);
  const savedTotal = retryPending && pendingRequest.current
    ? (JSON.parse(pendingRequest.current) as { expectedTotalCents: number }).expectedTotalCents : null;

  function invalidateTender() {
    setCashReceived("");
    setVoucherPreview(null);
    invalidateLoyalty();
    setVoucherError(null);
  }

  function handleAppointmentChange(id: string) {
    setAppointmentId(id);
    setManualServiceId("");
    setClientId("");
    setServiceAmount(((chargeableAppointments.find((a) => a.id === id)?.priceCents ?? 0) / 100).toFixed(2));
    invalidateTender();
  }

  function addProduct() {
    const product = products.find((p) => p.id === selectedProductId);
    const existing = cart.find((p) => p.productId === selectedProductId)?.quantity ?? 0;
    if (!product || !Number.isInteger(productQty) || productQty < 1 || existing + productQty > Math.min(100, product.stockQuantity)) {
      setFeedback("Cantidad inválida o stock insuficiente.");
      return;
    }
    setCart((old) => existing ? old.map((p) => p.productId === selectedProductId ? { ...p, quantity: p.quantity + productQty } : p) : [...old, { productId: selectedProductId, quantity: productQty }]);
    setSelectedProductId("");
    setProductQty(1);
    invalidateTender();
  }

  async function handleValidateVoucher() {
    if (!voucherCode.trim() || deposit > 0 || !validAmounts) return;
    setValidatingVoucher(true);
    setVoucherError(null);
    setVoucherPreview(null);
    try {
      const res = await fetch("/api/giftcards/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: voucherCode.trim(), targetAmountCents: targetForVoucher, serviceAmountCents: serviceCents ?? 0, serviceId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setVoucherError(data.error ?? "Código no válido");
        return;
      }
      setVoucherPreview({ ...data.validation, quoteKey });
      setCashReceived("");
    } catch {
      setVoucherError("No se pudo validar el código.");
    } finally {
      setValidatingVoucher(false);
    }
  }

  async function validateLoyalty(){
    if(!normalizeRedemptionCode(loyaltyToken)){setFeedback("Solicita un QR de canje BT- o BC-, no la tarjeta Wallet.");return;}
    if(!canValidateLoyalty||validatingLoyalty||busy||retryPending)return;
    const revision = ++loyaltyRevision.current;
    setValidatingLoyalty(true);setLoyaltyQuote(null);setFeedback(null);setCashReceived("");
    try{const r=await fetch("/api/pos/loyalty",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:loyaltyToken.trim(),appointmentId:appointmentId||null,clientId:appointmentId?null:clientId||null,serviceSubtotalCents:serviceCents})});
      const data=await r.json();if(revision!==loyaltyRevision.current)return;if(!r.ok){setFeedback(data.error??"No fue posible validar código");return;}setQuoteExpired(Date.parse(data.expiresAt)<=Date.now());setLoyaltyQuote({...data,key:loyaltyKey});setCashReceived("");
    }catch{if(revision===loyaltyRevision.current)setFeedback("Error al validar recompensa");}finally{setValidatingLoyalty(false);}
  }
  async function handleCheckout(e: React.FormEvent) {
    e.preventDefault();
    if (submitting.current || (!ready && !pendingRequest.current)) return;
    // Timers may be throttled in background tabs. Never initiate a fresh checkout
    // with an expired quote; retries of already submitted requests remain allowed.
    if (!pendingRequest.current && loyaltyToken.trim() &&
        (!activeLoyalty || Date.parse(activeLoyalty.expiresAt) <= Date.now())) {
      setQuoteExpired(true);
      return;
    }
    submitting.current = true;
    setBusy(true);
    setFeedback(null);
    setLastLink(null);
    setLastCash(null);
    try {
      if (!pendingRequest.current) {
        pendingRequest.current = JSON.stringify({
          appointmentId: appointmentId || null,
          clientId: appointmentId ? null : clientId || null,
          barberId: appointmentId ? null : barberId || null,
          serviceSubtotalCents: serviceCents,
          ...(appointmentId ? {} : manualService ? { serviceId: manualService.id } : {}),
          items: cart,
          tipCents,
          paymentMethod,
          voucherCode: voucherCode.trim() || null,
          loyaltyToken:loyaltyToken.trim()||null,
          notes,
          expectedTotalCents: total,
          cashReceivedCents: paymentMethod === "CASH" ? received : null,
          checkoutRequestId: crypto.randomUUID(),
        });
        try { sessionStorage.setItem(pendingKey, pendingRequest.current); } catch { /* The in-memory request still protects retries. */ }
      }
      const res = await fetch("/api/pos/sales", { method: "POST", headers: { "Content-Type": "application/json" }, body: pendingRequest.current });
      const data = await res.json();
      if (!res.ok) {
        if (res.status >= 500 || res.status === 401 || res.status === 403) throw new Error("Resultado desconocido");
        clearPending();
        setFeedback(data.error ?? "Error al registrar cobro");
        onDataChanged();
        return;
      }
      if (!data.sale?.id || !data.summary) throw new Error("Respuesta incompleta");
      clearPending();
      setSummary(data.summary);
      setCountedCash(((data.summary.cashTotalCents + data.summary.cashAdjustmentCents) / 100).toFixed(2));
      if (data.sale.paymentLinkUrl) setLastLink(data.sale.paymentLinkUrl);
      if (data.sale.cashReceivedCents != null) setLastCash({ totalCents: data.sale.totalCents, receivedCents: data.sale.cashReceivedCents, changeCents: data.sale.cashChangeCents });
      setAppointmentId("");
      setManualServiceId("");
      setClientId("");
      setServiceAmount("0");
      setSelectedProductId("");
      setCart([]);
      setProductQty(1);
      setTipAmount("0");
      setCashReceived("");
      setVoucherCode("");
      setLoyaltyToken("");setLoyaltyQuote(null);setHistoryVersion(v=>v+1);
      setVoucherPreview(null);
      setVoucherError(null);
      setNotes("");
      setFeedback(data.sale.paymentStatus === "PENDING_LINK" ? "Enlace generado. Venta pendiente de confirmación del pago." : "Cobro registrado, comisión calculada e inventario actualizado.");
      // An error refreshing history must not be confused with an unconfirmed payment.
      try {
        const listRes = await fetch("/api/pos/sales");
        if (listRes.ok) setSales((await listRes.json()).sales ?? []);
      } catch { /* The sale is already confirmed. */ }
      onDataChanged();
    } catch {
      if (pendingRequest.current) {
        setRetryPending(true);
        setFeedback("No se confirmó la respuesta. Reintenta este mismo cobro sin volver a recibir dinero; no se duplicará si ya fue registrado.");
      } else {
        setFeedback("No se pudieron actualizar los datos. Consulta las ventas recientes antes de cobrar otra vez.");
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function recoverOrder(saleId: string) {
    if (fulfilling) return;
    const externalId = window.prompt("Identificador de la sesión o preferencia existente en tu cuenta de cobro. No crees otro enlace.");
    if (!externalId?.trim()) return;
    setFulfilling(saleId);
    setFulfillmentMessage("");
    try {
      const res = await fetch(`/api/pos/sales/${encodeURIComponent(saleId)}/recover-checkout`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ externalId: externalId.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "No se confirmó el enlace");
      setFulfillmentMessage("Enlace existente verificado. Estado: " + data.status);
      const list = await fetch("/api/pos/sales", { cache: "no-store" });
      if (list.ok) setSales((await list.json()).sales ?? []);
    } catch (e) { setFulfillmentMessage(e instanceof Error ? e.message : "Consulta el estado del pedido."); }
    finally { setFulfilling(null); }
  }

  async function fulfillOrder(saleId: string) {
    if (fulfilling || !window.confirm("¿Confirmas que el cliente recibió todos los productos del pedido?")) return;
    setFulfilling(saleId);
    setFulfillmentMessage("");
    try {
      const res = await fetch(`/api/pos/sales/${encodeURIComponent(saleId)}/fulfill`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "No se pudo registrar la entrega");
      setSales(prev => prev.map(s => s.id === saleId ? { ...s, bookingProductFulfilled: true } : s));
      setFulfillmentMessage("Entrega registrada.");
    } catch (e) { setFulfillmentMessage(e instanceof Error ? e.message : "Consulta el estado del pedido."); }
    finally { setFulfilling(null); }
  }

  async function handleCashClose(e: React.FormEvent) {
    e.preventDefault();
    if (busy || retryPending) return;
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
      setBackupReminderMessage(data.backupReminder?.message ?? "El cierre quedó registrado. Revisa la protección de datos de tu barbería.");
      setShowBackupReminder(true);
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

      {showBackupReminder && (
        <div role="status" className="rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-4 py-3 text-xs text-amber-100 flex items-start justify-between gap-3">
          <div><p className="font-semibold">Cierre registrado. Protección de datos.</p><p className="mt-1 text-amber-100/75">{backupReminderMessage} El aviso no bloquea operaciones ni modifica el cierre.</p></div>
          <button type="button" onClick={() => setShowBackupReminder(false)} className="shrink-0 underline underline-offset-2">Cerrar</button>
        </div>
      )}
      {feedback && (
        <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2.5 text-xs text-[#dfbe7a] space-y-1">
          <p>{feedback}</p>
          {lastCash && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-1 text-sm" role="status">
              <span>Total: <strong>{money(lastCash.totalCents)}</strong></span>
              <span>Recibido: <strong>{money(lastCash.receivedCents)}</strong></span>
              <span className="text-emerald-300">Cambio confirmado: <strong className="text-xl">{money(lastCash.changeCents)}</strong></span>
            </div>
          )}
          {lastLink && (
            <p className="font-mono text-[11px] break-all">Enlace generado: {lastLink}</p>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Checkout Form */}
        <form
          onSubmit={handleCheckout}
          className="lg:col-span-12 surface-card rounded-xl p-4 sm:p-6 space-y-4"
        >
          <h2 className="font-serif text-2xl font-semibold flex items-center gap-2">
            <Receipt className="h-5 w-5 text-[#c9a45c]" />
            Cobrar cita o venta rápida
          </h2>

          <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(300px,400px)] gap-6">
          <fieldset disabled={busy || retryPending} className="min-w-0 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Cita pendiente (opcional)</label>
              <select
                aria-label="Cita pendiente"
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

          {!appointmentId && (
            <div>
              <label htmlFor="pos-client" className="block text-xs text-[#a19d94] mb-1">Cliente de la venta (opcional)</label>
              <ClientSearchSelect id="pos-client" value={clientId}
                onChange={id => { setClientId(id); invalidateTender(); }}
                placeholder="Venta de mostrador sin cliente" />
            </div>
          )}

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
          {!appointmentId && (
            <div>
              <label className="block text-xs text-[#a19d94] mb-1" htmlFor="pos-catalog-service">Servicio del catálogo (obligatorio para paquetes)</label>
              <select id="pos-catalog-service" value={manualServiceId}
                onChange={e => {
                  const selected = services.find(s => s.id === e.target.value && s.isActive);
                  setManualServiceId(e.target.value);
                  setServiceAmount(((selected?.priceCents ?? 0) / 100).toFixed(2));
                  invalidateTender();
                }}
                className="input-dark w-full rounded-md px-3 py-2 text-sm">
                <option value="">— Sin servicio de catálogo —</option>
                {services.filter(s => s.isActive).map(s => (
                  <option key={s.id} value={s.id}>{s.name} · {money(s.priceCents)}</option>
                ))}
              </select>
            </div>
          )}
          {zeroPrepaid && <p className="text-sm">Cita prepagada: se registrará el servicio sin generar un nuevo cobro.</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">
                Subtotal servicio ({currency})
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                aria-label="Subtotal servicio"
                value={manualService ? (manualService.priceCents / 100).toFixed(2) : serviceAmount}
                readOnly={Boolean(appointmentId || manualServiceId)}
                onChange={(e) => { setServiceAmount(e.target.value); invalidateTender(); }}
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
                aria-label="Propina"
                value={tipAmount}
                onChange={(e) => { setTipAmount(e.target.value); invalidateTender(); }}
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="sm:col-span-2">
              <label className="block text-xs text-[#a19d94] mb-1">
                Producto de inventario
              </label>
              <select
                aria-label="Producto de inventario"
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
                max={100}
                aria-label="Cantidad de producto"
                value={productQty}
                onChange={(e) => setProductQty(Number(e.target.value))}
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
          </div>

          <button type="button" onClick={addProduct} disabled={!selectedProductId} className="btn-ghost px-4 py-2 rounded-lg text-sm flex items-center gap-2"><Plus className="h-4 w-4" /> Añadir producto</button>
          {cartRows.length > 0 && <div className="rounded-xl border border-white/10 divide-y divide-white/10">
            {cartRows.map(row => <div key={row.productId} className="flex items-center gap-3 p-3 text-sm">
              <ShoppingCart className="w-4 h-4 text-[#c9a45c]" />
              <div className="flex-1 min-w-0"><p className="truncate">{row.product?.name ?? "Producto no disponible"}</p><p className="text-xs text-[#a19d94]">{row.quantity} × {money(row.product?.priceCents ?? 0)}</p></div>
              <strong className="tabular-nums">{money((row.product?.priceCents ?? 0) * row.quantity)}</strong>
              <button type="button" aria-label={"Quitar " + (row.product?.name ?? "producto")} onClick={() => { setCart(old => old.filter(p => p.productId !== row.productId)); invalidateTender(); }} className="p-2 rounded-md hover:bg-white/10"><Trash2 className="h-4 w-4" /></button>
            </div>)}
          </div>}
          {selectedProductId && <p className="text-xs text-amber-300">Añade o deselecciona el producto antes de cobrar.</p>}
          {cartInvalid && <p role="alert" className="text-red-300 text-xs">Revisa el stock de los productos añadidos.</p>}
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
                  onClick={() => { setPaymentMethod(m.id as "CASH" | "CARD" | "PAYMENT_LINK"); setCashReceived(""); invalidateLoyalty(); }}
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
                  invalidateLoyalty();
                  setVoucherPreview(null);
                  setVoucherError(null);
                  setCashReceived("");
                }}
                placeholder="Ej. GFT-XXXX-XXXX o PKG-XXXX-XXXX"
                className="input-dark flex-1 rounded-md px-3 py-1.5 text-xs font-mono uppercase"
              />
              <button
                type="button"
                onClick={handleValidateVoucher}
                disabled={validatingVoucher || !voucherCode.trim() || deposit > 0 || !validAmounts}
                className="btn-ghost px-3 py-1.5 rounded-md text-xs font-medium"
              >
                {validatingVoucher ? "Validando..." : "Validar"}
              </button>
            </div>
            {voucherError && <p className="text-[11px] text-red-300">{voucherError}</p>}
            {deposit > 0 && <p className="text-xs text-amber-300">No se combina una tarjeta de regalo con un anticipo aplicado.</p>}
            {activeVoucher && (
              <p className="text-[11px] text-emerald-300">
                ✓ {activeVoucher.title} — descuento aplicado:{" "}
                <strong>{formatCurrency(activeVoucher.discountCents, currency, locale)}</strong>
                {activeVoucher.type === "PREPAID_PACKAGE"
                  ? ` (quedarán ${Math.max(0, activeVoucher.remainingCredits - 1)} usos)`
                  : ""}
              </p>
            )}
          </div>

          <div className="rounded-lg border border-white/10 p-3 space-y-2">
            <label htmlFor="loyalty-token" className="block text-xs text-[#a19d94]">Recompensa o cupón de fidelidad (QR del cliente)</label>
            <div className="flex gap-2"><input id="loyalty-token" className="input-dark min-w-0 flex-1 rounded px-3 py-2 text-xs font-mono" value={loyaltyToken} onChange={e=>{setLoyaltyToken(e.target.value);invalidateLoyalty();setCashReceived("");}} placeholder="Escanea o pega BT- / BC-" autoComplete="off" onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void validateLoyalty();}}}/><button type="button" className="btn-ghost rounded px-3 py-2 text-xs" aria-label="Validar código de fidelidad" disabled={validatingLoyalty||!loyaltyToken.trim()||!canValidateLoyalty} onClick={validateLoyalty}>Validar</button></div>
            <LoyaltyQrScanner disabled={busy||retryPending||validatingLoyalty||Boolean(selectedAppointment?.depositCents)||Boolean(voucherCode.trim())||paymentMethod==="PAYMENT_LINK"} onScan={code=>{setLoyaltyToken(code);invalidateLoyalty();setCashReceived("");setFeedback("Código leído. Confirma cliente, importe y pulsa Validar.");}}/>
            {quoteExpired&&loyaltyQuote&&<p role="alert" className="text-xs text-amber-300">Código vencido. Solicita otro y valida de nuevo antes de cobrar.</p>}
            {activeLoyalty&&<p className="text-xs text-emerald-300">{activeLoyalty.rewardName}: −{money(activeLoyalty.discountCents)} · {activeLoyalty.pointsRequired} pts al confirmar · válido hasta {new Date(activeLoyalty.expiresAt).toLocaleTimeString(locale)}.</p>}
            <p className="text-xs text-[#a19d94]">Solo servicio, efectivo o tarjeta presencial. No se combina con anticipos ni otro cupón.</p>
          </div>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Nota interna del cobro (opcional)"
            className="input-dark w-full rounded-md px-3 py-2 text-sm"
          />

          </fieldset>
          <div className="rounded-2xl border border-white/10 bg-[#111115] p-4 sm:p-5 h-fit space-y-4">
            <div>
              <p className="text-xs font-medium uppercase tracking-widest text-[#a19d94]">Total a cobrar</p>
              <p className="text-4xl md:text-5xl text-[#dfbe7a] font-semibold tabular-nums tracking-tight break-all">{money(savedTotal ?? total)}</p>
              {!retryPending && <div className="text-sm space-y-1 pt-3 text-[#a19d94]">
                <div className="flex justify-between gap-2"><span>Servicio</span><span>{money(serviceCents ?? 0)}</span></div>
                <div className="flex justify-between gap-2"><span>Productos</span><span>{money(productsCents)}</span></div>
                <div className="flex justify-between gap-2"><span>Propina</span><span>{money(tipCents ?? 0)}</span></div>
                {deposit > 0 && <div className="flex justify-between text-emerald-300"><span>Anticipo estimado</span><span>−{money(deposit)}</span></div>}
                {discount > 0 && <div className="flex justify-between text-emerald-300"><span>Descuento</span><span>−{money(discount)}</span></div>}
              </div>}
            </div>
            {!retryPending && (paymentMethod === "CASH" ? (
              <fieldset disabled={busy || retryPending} className="min-w-0 space-y-3 border-t border-white/10 pt-4">
                <label htmlFor="cash-received" className="block text-sm font-medium">Efectivo recibido ({currency})</label>
                <input id="cash-received" inputMode="decimal" autoComplete="off" value={cashReceived} onChange={e => setCashReceived(e.target.value)} placeholder="0.00" className="input-dark w-full rounded-xl px-4 py-3 text-3xl font-semibold tabular-nums" />
                <div className="grid grid-cols-3 gap-2">
                  <button type="button" onClick={() => setCashReceived((total/100).toFixed(2))} className="btn-ghost rounded-lg py-2 text-xs col-span-3">Importe exacto · {money(total)}</button>
                  {(currency.toUpperCase() === "MXN" ? [50,100,200,500,1000] : [5,10,20,50,100]).map(value => <button type="button" key={value} onClick={() => setCashReceived((value).toFixed(2))} className="btn-ghost rounded-lg py-2 text-sm">{money(value*100)}</button>)}
                  <button type="button" onClick={() => setCashReceived("")} className="btn-ghost rounded-lg py-2 text-sm">Limpiar</button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {["1","2","3","4","5","6","7","8","9",".","0","borrar"].map(key => <button
                    key={key} type="button" aria-label={key === "borrar" ? "Borrar último dígito" : key}
                    onClick={() => setCashReceived(old => {
                      if (key === "borrar") return old.slice(0, -1);
                      const next = key === "." && !old ? "0." : old + key;
                      return parsePosAmount(next) !== null ? next : old;
                    })}
                    className="rounded-lg border border-white/10 bg-white/[0.06] hover:bg-white/[0.13] h-11 flex items-center justify-center text-lg font-medium tabular-nums">
                    {key === "borrar" ? <Delete className="w-5 h-5" /> : key}
                  </button>)}
                </div>
                <div aria-live="polite" className={"rounded-xl p-4 border " + (balance && balance.shortfallCents === 0 ? "bg-emerald-950/60 border-emerald-600/40 text-emerald-300" : "bg-amber-950/30 border-amber-600/30 text-amber-200")}>
                  <p className="text-xs uppercase tracking-wider">{balance && balance.shortfallCents === 0 ? "Cambio a entregar" : "Efectivo faltante"}</p>
                  <p className="text-3xl font-semibold tabular-nums">{money(balance ? balance.shortfallCents || balance.changeCents : total)}</p>
                  {received === null && cashReceived !== "" && <p className="text-xs">Ingresa un importe válido con hasta dos decimales.</p>}
                </div>
                <p className="text-xs text-[#a19d94]">Entrega el cambio después de confirmar el cobro.</p>
              </fieldset>
            ) : <p className="text-xs text-[#a19d94] border-t border-white/10 pt-3">{paymentMethod === "CARD" ? "Confirma únicamente después del pago en terminal." : "La venta quedará pendiente hasta que el proveedor confirme el pago."}</p>)}
            {retryPending && <p role="alert" className="text-sm text-amber-300">Cobro sin respuesta: conserva el efectivo y reintenta la solicitud guardada por {money(savedTotal ?? 0)}. No recibas dinero otra vez.</p>}
            {!validVoucher && !retryPending && <p role="alert" className="text-xs text-amber-300">Valida o elimina el cupón antes de cobrar.</p>}
            {depositUncertain && <p role="alert" className="text-xs text-amber-300">Concilia el anticipo antes de cobrar.</p>}
            <button type="submit" disabled={busy || closing || (!ready && !retryPending)} className="btn-gold w-full py-3.5 rounded-xl text-base font-semibold">
              {busy ? "Registrando venta..." : retryPending ? "Reintentar mismo cobro" : paymentMethod === "PAYMENT_LINK" ? "Generar enlace de pago" : "Confirmar cobro · " + money(total)}
            </button>
          </div>
          </div>
        </form>

        {/* Cash Register Close */}
        <form
          onSubmit={handleCashClose}
          className="lg:col-span-12 surface-card rounded-xl p-6 space-y-4 h-fit"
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
            disabled={closing || busy || retryPending}
            className="btn-ghost w-full py-2.5 rounded-md text-xs font-semibold border-[#c9a45c]/40 text-[#dfbe7a]"
          >
            {closing ? "Cerrando turno..." : "Ejecutar cierre de caja"}
          </button>
        </form>
      </div>

      <LoyaltyRedemptionHistory refreshKey={tenantId+":"+historyVersion} money={money} locale={locale}/>
      {/* Recent Sales Table */}
      <section className="surface-card rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/[0.08]">
          <h3 className="font-serif text-xl font-semibold">Ventas Recientes</h3>
        </div>
        <div className="overflow-x-auto">
          {fulfillmentMessage && <p role="status" className="p-3 text-sm text-[#d4b06a]">{fulfillmentMessage}</p>}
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
                    {s.bookingProductOrderId && <div className="mt-1 text-xs text-[#d4b06a]">
                      Pedido web {s.bookingProductOrderId.slice(0, 8)} · {s.bookingProductFulfilled ? "Entregado" : "Por entregar"}
                      {allowBookingRecovery && s.bookingProductCheckoutStatus === "REVIEW" && s.paymentStatus === "PENDING_LINK" && <button type="button"
                        className="btn-ghost mt-1 block rounded-md px-2 py-1" disabled={fulfilling !== null}
                        onClick={() => recoverOrder(s.id)}>Recuperar enlace existente</button>}
                      {s.paymentStatus === "PAID" && !s.bookingProductFulfilled && <button type="button"
                        className="btn-ghost mt-1 block rounded-md px-2 py-1" disabled={fulfilling !== null}
                        onClick={() => fulfillOrder(s.id)}>Registrar entrega</button>}
                    </div>}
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
                    {s.cashReceivedCents !== null && (
                      <div className="text-xs font-normal text-[#a19d94]">Recibido: {money(s.cashReceivedCents)} · Cambio: {money(s.cashChangeCents ?? 0)}</div>
                    )}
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
