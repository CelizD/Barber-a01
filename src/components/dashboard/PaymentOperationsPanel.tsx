"use client";
import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import { ConnectedPaymentAccounts } from "./ConnectedPaymentAccounts";
import { FinancialReconciliationReport } from "./FinancialReconciliationReport";
import { FinancialMfaMaintenance } from "./FinancialMfaMaintenance";
import { formatCurrency } from "@/lib/format";
type RefType = "pos_sale" | "appointment_deposit";
type Row = {
  id: string;
  status: string;
  amountCents: number;
  provider: string | null;
  appointmentStatus?: string;
};
type Case = {
  id: string;
  referenceType: RefType;
  referenceId: string;
  kind: string;
  status: string;
  reason: string;
  evidenceJson: {
    detail?: string;
    state?: string;
    requestedAmountCents?: number;
    refundBaselineCents?: number;
    requiresManualResolution?: boolean;
  };
};
type FinancialEntry = {
  id: string;
  kind: string;
  referenceType: string;
  referenceId: string;
  method: string;
  providerAccountId?: string | null;
  amountCents: number;
  currency: string;
  createdAt: string;
  reason: string | null;
};
type Execution = {
  id: string;
  caseId: string;
  referenceId: string;
  referenceType: RefType;
  amountCents: number;
  baselineCents: number;
  state: string;
};
type Data = {
  executions?: Execution[];
  refundExecutionEnabled?: boolean;
  mfaEnabled?: boolean;
  sales: Row[];
  appointments: Row[];
  cases: Case[];
  financialEntries: FinancialEntry[];
  paymentAccounts?: { id: string; provider: string; remoteAccountId: string }[];
};
type Target = { referenceType: RefType; referenceId: string; status: string };
const names: Record<string, string> = {
  PENDING: "Anticipo pendiente",
  PENDING_LINK: "Cobro pendiente",
  PAID: "Pagado",
  REFUNDED: "Reembolsado",
  CANCELLED: "Cancelado",
  REVIEW_REQUIRED: "Revisión requerida",
  REFUND_REQUESTED: "Reembolso solicitado",
  REFUND_CONFIRMED: "Reembolso confirmado",
  CANCELLED_CONFIRMED: "Cancelación confirmada",
  RECONCILED: "Conciliado",
  CANCELLATION: "Cancelación",
  REFUND: "Reembolso",
  DISCREPANCY: "Conciliación",
};
export function PaymentOperationsPanel({
  currency,
  locale,
  onDataChanged,
}: {
  currency: string;
  locale: string;
  onDataChanged: () => void;
}) {
  const [data, setData] = useState<Data>({
      sales: [],
      appointments: [],
      cases: [],
      financialEntries: [],
    }),
    [target, setTarget] = useState<Target | null>(null),
    [reason, setReason] = useState(""),
    [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [link, setLink] = useState(""),
    [loaded, setLoaded] = useState(false);
  const [accountFilter, setAccountFilter] = useState("all");
  const [refundAmount, setRefundAmount] = useState("");
  const [financialPassword, setFinancialPassword] = useState("");
  const [financialCode, setFinancialCode] = useState("");
  const [qr, setQr] = useState("");
  const [acknowledge, setAcknowledge] = useState(false);

  const [adjustmentAmount, setAdjustmentAmount] = useState("");
  const [adjustmentReason, setAdjustmentReason] = useState("");
  const [adjustmentId, setAdjustmentId] = useState("");
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/payments/operations", { cache: "no-store" });
      if (!r.ok) throw Error();
      setData(await r.json());
      setLoaded(true);
    } catch {
      setMessage("No se pudo cargar conciliación.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  function select(referenceType: RefType, referenceId: string, status: string) {
    setTarget({ referenceType, referenceId, status });
    setFinancialPassword("");
    setFinancialCode("");
    setQr("");
    setAcknowledge(false);
    setReason("");
    setRefundAmount("");
    setConfirm(false);
    setLink("");
    setMessage("");
  }
  async function act(action: "issue_deposit_link" | "cancel" | "request_refund" | "reconcile") {
    if (!target || busy) return;
    setBusy(true);
    setMessage("");
    setLink("");
    try {
      const body =
        action === "issue_deposit_link"
          ? { action, appointmentId: target.referenceId }
          : {
              action,
              ...target,
              reason: reason.trim(),
              noFulfillmentConfirmed: confirm,
              ...(action === "request_refund" && refundAmount.trim()
                ? { amountCents: Math.round(Number(refundAmount) * 100) }
                : {}),
            };
      const r = await fetch("/api/payments/operations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!r.ok) {
        setMessage(d.error ?? "Operación no confirmada");
        return;
      }
      if (d.url) {
        setLink(d.url);
        setMessage("Enlace generado. Compártelo únicamente con el cliente.");
      } else {
        setMessage(
          (names[d.status] ?? "Operación registrada") + ". " + (d.evidenceJson?.detail ?? ""),
        );
        setTarget(null);
      }
      onDataChanged();
    } catch {
      setMessage("No se confirmó la operación. Consulta el expediente antes de reintentar.");
    } finally {
      await load();
      setBusy(false);
    }
  }
  async function adjust(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const amountCents = Math.round(Number(adjustmentAmount) * 100);
    if (
      !Number.isSafeInteger(amountCents) ||
      amountCents === 0 ||
      adjustmentReason.trim().length < 5
    ) {
      setMessage("Indica importe y motivo del movimiento real de efectivo.");
      return;
    }
    const referenceId = adjustmentId || crypto.randomUUID();
    setAdjustmentId(referenceId);
    setBusy(true);
    try {
      const res = await fetch("/api/payments/operations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "cash_adjustment",
          referenceId,
          amountCents,
          reason: adjustmentReason,
        }),
      });
      const result = await res.json();
      if (!res.ok) {
        setMessage(result.error ?? "Ajuste no confirmado");
        return;
      }
      setAdjustmentId("");
      setAdjustmentAmount("");
      setAdjustmentReason("");
      setMessage("Movimiento de efectivo registrado.");
      onDataChanged();
    } catch {
      setMessage("No se confirmó el ajuste. Reintenta con los mismos datos.");
    } finally {
      await load();
      setBusy(false);
    }
  }
  const activeRefund =
    target &&
    data.cases.find(
      (c) =>
        c.referenceId === target.referenceId &&
        c.referenceType === target.referenceType &&
        c.kind === "REFUND" &&
        c.status === "REFUND_REQUESTED",
    );
  const openDiscrepancy =
    target &&
    data.cases.find(
      (c) =>
        c.referenceId === target.referenceId &&
        c.referenceType === target.referenceType &&
        c.kind === "DISCREPANCY" &&
        c.status === "REVIEW_REQUIRED",
    );
  const activeExecution =
    target &&
    (data.executions ?? []).find(
      (e) =>
        e.referenceId === target.referenceId &&
        e.referenceType === target.referenceType &&
        (e.state !== "CONFIRMED" ||
          (activeRefund &&
            e.caseId === activeRefund.id &&
            e.baselineCents === activeRefund.evidenceJson.refundBaselineCents)),
    );
  async function financialAction(action: "mfa_start" | "mfa_confirm" | "execute_refund") {
    if (busy || !financialPassword) return;
    if (action === "execute_refund" && (!target || !activeRefund || !acknowledge)) return;
    setBusy(true);
    setMessage("");
    try {
      const payload =
        action === "execute_refund" && target && activeRefund
          ? {
              action,
              referenceType: target.referenceType,
              referenceId: target.referenceId,
              caseId: activeRefund.id,
              amountCents: activeRefund.evidenceJson.requestedAmountCents,
              baselineCents: activeRefund.evidenceJson.refundBaselineCents,
              password: financialPassword,
              code: financialCode,
            }
          : { action, password: financialPassword, code: financialCode };
      const res = await fetch("/api/payments/operations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await res.json();
      if (!res.ok) {
        setMessage(result.error ?? "No se confirmó");
        return;
      }
      if (action === "mfa_start") {
        setQr(result.qrDataUrl);
        setMessage("Escanea el QR y confirma con un código.");
      } else if (action === "mfa_confirm") {
        setQr("");
        setMessage("MFA activado. Espera el siguiente código antes de ejecutar un reembolso.");
      } else {
        setMessage(
          result.state === "CONFIRMED"
            ? "Reembolso verificado en el proveedor."
            : "Ejecución registrada: no repitas la devolución. Consulta su estado.",
        );
        onDataChanged();
      }
    } catch {
      setMessage(
        "No se confirmó la operación. Actualiza y consulta el expediente; no repitas una devolución.",
      );
    } finally {
      setFinancialPassword("");
      setFinancialCode("");
      setAcknowledge(false);
      await load();
      setBusy(false);
    }
  }
  const renderRows = (rows: Row[], type: RefType) =>
    rows.map((r) => (
      <button
        key={r.id}
        type="button"
        disabled={busy}
        onClick={() => select(type, r.id, r.status)}
        className={
          "w-full flex justify-between items-center gap-2 text-left px-3 py-3 border-b border-white/10 hover:bg-white/5 " +
          (target?.referenceId === r.id ? "bg-[#c9a45c]/10" : "")
        }
      >
        <span>
          <span className="text-sm">
            {r.id.slice(0, 8)} · {formatCurrency(r.amountCents, currency, locale)}
          </span>
          <span className="block text-xs text-[#a19d94]">
            {r.provider ?? "Sin enlace"} · {names[r.status] ?? r.status}
            {r.appointmentStatus ? " · " + r.appointmentStatus : ""}
          </span>
        </span>
        <span className="text-xs text-[#dfbe7a]">Seleccionar</span>
      </button>
    ));
  return (
    <section className="surface-card p-5 rounded-xl space-y-4">
      <div className="flex justify-between gap-3">
        <div>
          <h3 className="font-semibold text-lg">Conciliación y reembolsos</h3>
          <p className="text-xs text-[#a19d94]">
            Administra anticipos, cancelaciones y devoluciones verificadas.
          </p>
        </div>
        <button
          disabled={busy}
          onClick={() => void load()}
          className="btn-ghost rounded px-3 py-2 text-xs"
        >
          Actualizar
        </button>
      </div>
      {message && (
        <p role="status" className="p-3 rounded border border-[#c9a45c]/30 text-sm text-[#dfbe7a]">
          {message}
        </p>
      )}
      {link && (
        <div className="flex flex-wrap gap-2">
          <a href={link} target="_blank" rel="noreferrer" className="text-sm underline break-all">
            {link}
          </a>
          <button
            onClick={() =>
              void navigator.clipboard
                .writeText(link)
                .then(() => setMessage("Enlace copiado"))
                .catch(() => setMessage("Copia el enlace manualmente"))
            }
            className="btn-ghost text-xs px-3 py-2"
          >
            Copiar
          </button>
        </div>
      )}
      <div className="grid md:grid-cols-2 gap-3">
        <div className="border border-white/10 rounded-lg">
          <h4 className="p-3 font-medium text-sm">Ventas POS</h4>
          <div className="max-h-72 overflow-y-auto">
            {renderRows(data.sales, "pos_sale")}
            {loaded && !data.sales.length && (
              <p className="p-3 text-xs text-[#a19d94]">Sin cobros electrónicos</p>
            )}
          </div>
        </div>
        <div className="border border-white/10 rounded-lg">
          <h4 className="p-3 font-medium text-sm">Anticipos de citas</h4>
          <div className="max-h-72 overflow-y-auto">
            {renderRows(data.appointments, "appointment_deposit")}
            {loaded && !data.appointments.length && (
              <p className="p-3 text-xs text-[#a19d94]">Sin anticipos</p>
            )}
          </div>
        </div>
      </div>
      {target && (
        <div className="p-4 border border-[#c9a45c]/30 rounded-lg space-y-3">
          <div className="flex justify-between">
            <h4 className="font-medium">Operar {target.referenceId.slice(0, 8)}</h4>
            <button disabled={busy} onClick={() => setTarget(null)} className="underline text-xs">
              Cerrar
            </button>
          </div>
          {target.referenceType === "appointment_deposit" && target.status === "PENDING" && (
            <button
              disabled={busy}
              onClick={() => void act("issue_deposit_link")}
              className="btn-gold rounded px-3 py-2 text-sm"
            >
              Generar / recuperar enlace de anticipo
            </button>
          )}
          <label className="block text-xs text-[#a19d94]">
            Motivo
            <textarea
              rows={2}
              maxLength={400}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="input-dark rounded p-2 block w-full mt-1"
            />
          </label>
          {["PENDING", "PENDING_LINK"].includes(target.status) && (
            <label className="flex gap-2 items-start text-sm">
              <input
                type="checkbox"
                checked={confirm}
                onChange={(e) => setConfirm(e.target.checked)}
              />
              Confirmo que no hubo entrega de productos ni servicio.
            </label>
          )}
          {activeRefund && (
            <p role="status" className="text-sm text-[#dfbe7a]">
              Solicitud pendiente
              {typeof activeRefund.evidenceJson.requestedAmountCents === "number" &&
                " por " +
                  formatCurrency(activeRefund.evidenceJson.requestedAmountCents, currency, locale)}
              . Consulta el proveedor antes de solicitar otro reembolso.
            </p>
          )}
          {openDiscrepancy && (
            <p role="alert" className="text-sm text-red-300">
              Existe una inconsistencia abierta; las nuevas solicitudes están bloqueadas.
            </p>
          )}
          {target.status === "PAID" && !activeRefund && !openDiscrepancy && !activeExecution && (
            <label className="block text-xs">
              Monto de devolución parcial ({currency}); vacío = saldo reembolsable
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={refundAmount}
                onChange={(e) => setRefundAmount(e.target.value)}
                className="input-dark block w-full rounded p-2 mt-1"
              />
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            {["PENDING", "PENDING_LINK"].includes(target.status) && (
              <button
                disabled={busy || !confirm || reason.trim().length < 5}
                onClick={() => void act("cancel")}
                className="border border-red-400/40 rounded-md px-3 py-2 text-red-300 text-sm disabled:opacity-40"
              >
                Solicitar cancelación
              </button>
            )}
            {target.status === "PAID" && !activeRefund && !openDiscrepancy && !activeExecution && (
              <button
                disabled={busy || reason.trim().length < 5}
                onClick={() => void act("request_refund")}
                className="btn-ghost rounded px-3 py-2 text-sm disabled:opacity-40"
              >
                Solicitar reembolso
              </button>
            )}
            <button
              disabled={busy || reason.trim().length < 5}
              onClick={() => void act("reconcile")}
              className="btn-gold rounded px-3 py-2 text-sm disabled:opacity-40"
            >
              Consultar proveedor
            </button>
          </div>
          {activeExecution && (
            <p role="alert" className="text-sm text-amber-300">
              Ejecución {activeExecution.id.slice(0, 8)} · {activeExecution.state}. No envíes otra
              devolución; consulta al proveedor.
            </p>
          )}
          {data.refundExecutionEnabled &&
            activeRefund &&
            !activeExecution &&
            !openDiscrepancy &&
            target.status === "PAID" && (
              <div className="border border-white/10 rounded p-3 space-y-3">
                <h5 className="font-medium">
                  {data.mfaEnabled
                    ? "Autorizar devolución real"
                    : "Activar autenticador financiero"}
                </h5>
                {!data.mfaEnabled && qr && (
                  <Image unoptimized src={qr} alt="QR de activación MFA" width={220} height={220} />
                )}
                <label className="block text-sm">
                  Contraseña actual
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={financialPassword}
                    onChange={(e) => setFinancialPassword(e.target.value)}
                    className="input-dark w-full rounded p-2"
                  />
                </label>
                {(data.mfaEnabled || qr) && (
                  <label className="block text-sm">
                    Código del autenticador
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={financialCode}
                      onChange={(e) => setFinancialCode(e.target.value.replace(/[^0-9]/g, ""))}
                      className="input-dark w-full rounded p-2"
                    />
                  </label>
                )}
                {data.mfaEnabled ? (
                  <>
                    <label className="flex gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={acknowledge}
                        onChange={(e) => setAcknowledge(e.target.checked)}
                      />
                      Confirmo la devolución real de{" "}
                      {formatCurrency(
                        activeRefund.evidenceJson.requestedAmountCents ?? 0,
                        currency,
                        locale,
                      )}{" "}
                      al medio original.
                    </label>
                    <button
                      disabled={
                        busy || !acknowledge || !financialPassword || financialCode.length !== 6
                      }
                      className="rounded px-3 py-2 bg-red-900 text-white disabled:opacity-50"
                      onClick={() => void financialAction("execute_refund")}
                    >
                      Autorizar y enviar devolución
                    </button>
                  </>
                ) : (
                  <button
                    disabled={busy || !financialPassword || (!!qr && financialCode.length !== 6)}
                    className="btn-gold rounded px-3 py-2"
                    onClick={() => void financialAction(qr ? "mfa_confirm" : "mfa_start")}
                  >
                    {qr ? "Confirmar activación" : "Generar QR"}
                  </button>
                )}
              </div>
            )}
          <p className="text-xs text-[#a19d94]">
            La solicitud por sí sola no envía dinero.{" "}
            {data.refundExecutionEnabled
              ? "La ejecución requiere contraseña, código MFA nuevo y confirmación expresa del monto. No repitas una ejecución incierta."
              : "La ejecución por API está deshabilitada. Verifica cualquier devolución realizada en el panel del proveedor."}
          </p>
        </div>
      )}
      <ConnectedPaymentAccounts />
      <FinancialReconciliationReport />
      {data.mfaEnabled && <FinancialMfaMaintenance />}
      <form onSubmit={adjust} className="border border-white/10 rounded-lg p-4 space-y-2">
        <h4 className="font-medium">Movimiento de efectivo</h4>
        <p className="text-xs text-[#a19d94]">
          Importe positivo para una entrada real; negativo para un retiro real. No mueve dinero ni
          altera ventas.
        </p>
        <input
          aria-label="Importe de efectivo"
          type="number"
          step="0.01"
          required
          value={adjustmentAmount}
          onChange={(e) => setAdjustmentAmount(e.target.value)}
          className="input-dark rounded p-2 w-full"
          placeholder="Importe (+ / -)"
        />
        <input
          aria-label="Motivo de efectivo"
          required
          minLength={5}
          maxLength={400}
          value={adjustmentReason}
          onChange={(e) => setAdjustmentReason(e.target.value)}
          className="input-dark rounded p-2 w-full"
          placeholder="Motivo"
        />
        <button disabled={busy} className="btn-gold rounded px-3 py-2 text-sm">
          Registrar ajuste
        </button>
      </form>
      <div>
        <h4 className="font-medium">Historial financiero</h4>
        <p className="text-xs text-[#a19d94]">
          Últimos 200 movimientos verificados o registrados desde la activación; no sustituye un
          libro fiscal.
        </p>
        <label className="text-xs block mt-2">
          Cuenta de cobro
          <select
            className="input-dark rounded p-2 w-full"
            value={accountFilter}
            onChange={(e) => setAccountFilter(e.target.value)}
          >
            <option value="all">Todos los movimientos</option>
            <option value="legacy">Sin cuenta vinculada (históricos y efectivo)</option>
            {(data.paymentAccounts ?? []).map((a) => (
              <option value={a.id} key={a.id}>
                {a.provider} · {a.remoteAccountId}
              </option>
            ))}
          </select>
        </label>
        <div className="max-h-80 overflow-y-auto divide-y divide-white/10">
          {(data.financialEntries ?? [])
            .filter(
              (r) =>
                accountFilter === "all" ||
                (accountFilter === "legacy"
                  ? !r.providerAccountId
                  : r.providerAccountId === accountFilter),
            )
            .map((r) => (
              <div key={r.id} className="flex justify-between gap-3 py-2 text-sm">
                <div>
                  <p>
                    {r.kind === "CAPTURE" ? "Cobro" : r.kind === "REFUND" ? "Reembolso" : "Ajuste"}{" "}
                    · {r.method} · {r.referenceId.slice(0, 8)}
                    {r.providerAccountId &&
                      " · " +
                        ((data.paymentAccounts ?? []).find((a) => a.id === r.providerAccountId)
                          ?.remoteAccountId ?? r.providerAccountId.slice(0, 8))}
                  </p>
                  <p className="text-xs text-[#a19d94]">
                    {new Date(r.createdAt).toLocaleString(locale)} {r.reason ?? ""}
                  </p>
                </div>
                <span className={r.amountCents < 0 ? "text-red-300" : "text-[#dfbe7a]"}>
                  {formatCurrency(r.amountCents, r.currency, locale)}
                </span>
              </div>
            ))}
        </div>
      </div>
      <div>
        <h4 className="font-medium mb-2">Expedientes</h4>
        <div className="max-h-96 overflow-y-auto divide-y divide-white/10">
          {data.cases.map((c) => (
            <div key={c.id} className="py-3 flex flex-wrap justify-between gap-2 text-sm">
              <div>
                <p>
                  {names[c.kind]} · {c.referenceId.slice(0, 8)} ·{" "}
                  <span className="text-[#dfbe7a]">{names[c.status]}</span>
                </p>
                <p className="text-xs text-[#a19d94]">
                  {c.reason} · {c.evidenceJson.detail}
                  {c.evidenceJson.requiresManualResolution &&
                    " · Requiere investigación financiera"}
                  {typeof c.evidenceJson.requestedAmountCents === "number" &&
                    " · Solicitado: " +
                      formatCurrency(c.evidenceJson.requestedAmountCents, currency, locale)}
                </p>
              </div>
              <button
                disabled={busy}
                className="underline text-xs"
                onClick={() =>
                  select(
                    c.referenceType,
                    c.referenceId,
                    (c.referenceType === "pos_sale" ? data.sales : data.appointments).find(
                      (x) => x.id === c.referenceId,
                    )?.status ?? "REVIEW",
                  )
                }
              >
                Revisar
              </button>
            </div>
          ))}
          {loaded && !data.cases.length && (
            <p className="text-xs text-[#a19d94]">No hay expedientes.</p>
          )}
        </div>
      </div>
    </section>
  );
}
