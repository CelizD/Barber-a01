"use client";

import { useState } from "react";
import { Download, FileText, Printer, Receipt } from "lucide-react";
import { formatPosCurrency as formatCurrency } from "@/modules/pos/cash";

interface Props {
  data: {
    receipt: {
      id: string;
      receiptType: "TICKET" | "CFDI_4_0";
      folio: string;
      cfdiUuid: string | null;
      pacStatus: string;
      receptorRfc: string;
      receptorName: string;
      receptorRegimen: string;
      receptorUsoCfdi: string;
      receptorPostalCode: string | null;
      subtotalCents: number;
      ivaCents: number;
      tipCents: number;
      totalCents: number;
      currency: string;
      shareToken: string;
      hasXml: boolean;
      createdAt: string;
    };
    tenant: {
      name: string;
      slug: string;
      address: string | null;
      phone: string | null;
      locale: string;
      currency: string;
    };
    fiscalProfile: {
      rfc: string;
      razonSocial: string;
      regimenFiscal: string;
      postalCode: string;
    } | null;
    sale: {
      paymentMethod: string;
      serviceSubtotalCents: number;
      loyaltyDiscountCents:number;
      productsSubtotalCents: number;
      tipCents: number;
      totalCents: number;
      cashReceivedCents: number | null;
      cashChangeCents: number | null;
      notes: string | null;
      barberName: string | null;
      items: {
        name: string;
        quantity: number;
        unitPriceCents: number;
        lineTotalCents: number;
      }[];
    };
    qrDataUrl: string;
  };
}

const PAYMENT_LABELS: Record<string, string> = {
  CASH: "01 - Efectivo",
  CARD: "04 - Tarjeta",
  PAYMENT_LINK: "03 - Enlace / Transferencia",
};

export function PrintableReceiptView({ data }: Props) {
  const { receipt, tenant, fiscalProfile, sale, qrDataUrl } = data;
  const [mode, setMode] = useState<"THERMAL" | "PDF">(
    receipt.pacStatus === "TIMBRADO_LIVE" ? "PDF" : "THERMAL",
  );

  const isCfdi = receipt.pacStatus === "TIMBRADO_LIVE";

  const issuedDate = new Date(receipt.createdAt).toLocaleString(tenant.locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });

  return (
    <div className="min-h-screen bg-[#09090b] text-[#f4f1ea] py-8 px-4 print:bg-white print:text-black print:p-0">
      {/* Action Bar (hidden when printing) */}
      <div className="max-w-3xl mx-auto mb-6 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setMode("THERMAL")}
            className={`px-3.5 py-2 rounded-md text-xs font-medium flex items-center gap-1.5 ${
              mode === "THERMAL" ? "btn-gold" : "btn-ghost text-[#a19d94]"
            }`}
          >
            <Receipt className="h-3.5 w-3.5" />
            Ticket Térmico 80mm
          </button>
          <button
            type="button"
            onClick={() => setMode("PDF")}
            className={`px-3.5 py-2 rounded-md text-xs font-medium flex items-center gap-1.5 ${
              mode === "PDF" ? "btn-gold" : "btn-ghost text-[#a19d94]"
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            Tamaño carta / PDF
          </button>
        </div>

        <div className="flex gap-2">
          {receipt.hasXml && (
            <a
              href={`/api/receipts/${receipt.shareToken}/xml`}
              className="btn-ghost px-3.5 py-2 rounded-md text-xs font-medium flex items-center gap-1.5 text-[#dfbe7a]"
            >
              <Download className="h-3.5 w-3.5" />
              Descargar XML
            </a>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className="btn-gold px-4 py-2 rounded-md text-xs font-semibold flex items-center gap-1.5"
          >
            <Printer className="h-3.5 w-3.5" />
            Imprimir / Guardar PDF
          </button>
        </div>
      </div>

      {mode === "THERMAL" ? (
        /* 80mm Thermal Receipt Layout */
        <div className="mx-auto w-[310px] bg-white text-black font-mono text-[11px] leading-relaxed p-4 rounded-lg shadow-2xl print:shadow-none print:rounded-none print:w-[80mm] print:p-2">
          <div className="text-center border-b border-dashed border-black/40 pb-2.5">
            <p className="font-bold text-sm uppercase">{tenant.name}</p>
            {fiscalProfile && (
              <>
                <p className="text-[10px]">{fiscalProfile.razonSocial}</p>
                <p className="text-[10px]">RFC: {fiscalProfile.rfc}</p>
                <p className="text-[10px]">
                  Régimen: {fiscalProfile.regimenFiscal} · CP: {fiscalProfile.postalCode}
                </p>
              </>
            )}
            {tenant.address && <p className="text-[10px] mt-0.5">{tenant.address}</p>}
            {tenant.phone && <p className="text-[10px]">Tel: {tenant.phone}</p>}
          </div>

          <div className="py-2 border-b border-dashed border-black/40 space-y-0.5 text-[10px]">
            <div className="flex justify-between">
              <span>FOLIO:</span>
              <span className="font-bold">{receipt.folio}</span>
            </div>
            <div className="flex justify-between">
              <span>FECHA:</span>
              <span>{issuedDate}</span>
            </div>
            <div className="flex justify-between">
              <span>PAGO:</span>
              <span>{PAYMENT_LABELS[sale.paymentMethod] ?? sale.paymentMethod}</span>
            </div>
            {sale.barberName && (
              <div className="flex justify-between">
                <span>BARBERO:</span>
                <span>{sale.barberName}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span>CLIENTE:</span>
              <span className="truncate max-w-[170px]">{receipt.receptorName}</span>
            </div>
          </div>

          <div className="py-2 border-b border-dashed border-black/40 space-y-1">
            {sale.serviceSubtotalCents > 0 && (
              <div className="flex justify-between">
                <span>1x Servicio de barbería</span>
                <span>{formatCurrency(sale.serviceSubtotalCents, tenant.currency, tenant.locale)}</span>
              </div>
            )}
            {sale.loyaltyDiscountCents>0&&<div className="flex justify-between text-[10px]"><span>Recompensa fidelidad</span><span>−{formatCurrency(sale.loyaltyDiscountCents,tenant.currency,tenant.locale)}</span></div>}
            {sale.items.map((item, idx) => (
              <div key={idx} className="flex justify-between">
                <span>
                  {item.quantity}x {item.name}
                </span>
                <span>{formatCurrency(item.lineTotalCents, tenant.currency, tenant.locale)}</span>
              </div>
            ))}
          </div>

          <div className="py-2 border-b border-dashed border-black/40 space-y-0.5">
            <div className="flex justify-between text-[10px]">
              <span>SUBTOTAL (sin IVA):</span>
              <span>{formatCurrency(receipt.subtotalCents, tenant.currency, tenant.locale)}</span>
            </div>
            <div className="flex justify-between text-[10px]">
              <span>IVA (16%):</span>
              <span>{formatCurrency(receipt.ivaCents, tenant.currency, tenant.locale)}</span>
            </div>
            {receipt.tipCents > 0 && (
              <div className="flex justify-between text-[10px]">
                <span>PROPINA:</span>
                <span>{formatCurrency(receipt.tipCents, tenant.currency, tenant.locale)}</span>
              </div>
            )}
            <div className="flex justify-between font-bold text-xs pt-1">
              <span>TOTAL {receipt.currency}:</span>
              <span>{formatCurrency(receipt.totalCents, tenant.currency, tenant.locale)}</span>
            </div>
          </div>

          {sale.paymentMethod === "CASH" && sale.cashReceivedCents !== null && sale.cashChangeCents !== null && (
            <div className="py-2 border-b border-dashed border-black/40 space-y-1">
              <div className="flex justify-between"><span>EFECTIVO RECIBIDO:</span><span>{formatCurrency(sale.cashReceivedCents, tenant.currency, tenant.locale)}</span></div>
              <div className="flex justify-between font-bold"><span>CAMBIO:</span><span>{formatCurrency(sale.cashChangeCents, tenant.currency, tenant.locale)}</span></div>
            </div>
          )}

          {receipt.cfdiUuid && (
            <div className="py-2 border-b border-dashed border-black/40 text-[9px] break-all">
              <p className="font-bold">CFDI 4.0 · UUID SAT:</p>
              <p>{receipt.cfdiUuid}</p>
              <p>RFC Receptor: {receipt.receptorRfc} · Uso: {receipt.receptorUsoCfdi}</p>
            </div>
          )}

          <div className="pt-3 flex flex-col items-center text-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qrDataUrl} alt="QR verificación" className="h-28 w-28" />
            {!isCfdi && <p className="text-[9px] mt-1">No es una factura (CFDI)</p>}
            <p className="text-[10px] mt-1">¡Gracias por su preferencia!</p>
          </div>
        </div>
      ) : (
        /* Full PDF / CFDI 4.0 A4 Invoice Layout */
        <div className="max-w-3xl mx-auto bg-white text-zinc-900 rounded-xl shadow-2xl p-8 space-y-6 print:shadow-none print:rounded-none print:max-w-none print:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-200 pb-6">
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-amber-700 font-semibold">
                {isCfdi
                  ? "Comprobante Fiscal Digital por Internet (CFDI 4.0)"
                  : "Comprobante de Venta"}
              </p>
              <h1 className="font-serif text-3xl font-bold text-zinc-950 mt-1">{tenant.name}</h1>
              {fiscalProfile && (
                <div className="text-xs text-zinc-600 mt-1 space-y-0.5">
                  <p className="font-semibold text-zinc-900">{fiscalProfile.razonSocial}</p>
                  <p>
                    RFC Emisor: <strong>{fiscalProfile.rfc}</strong> · Régimen:{" "}
                    {fiscalProfile.regimenFiscal}
                  </p>
                  <p>Lugar de expedición (CP): {fiscalProfile.postalCode}</p>
                </div>
              )}
            </div>

            <div className="text-right text-xs space-y-1">
              <p className="text-base font-bold text-zinc-950">Folio: {receipt.folio}</p>
              <p className="text-zinc-600">Fecha: {issuedDate}</p>
              <p className="text-zinc-600">
                Forma de pago: {PAYMENT_LABELS[sale.paymentMethod] ?? sale.paymentMethod}
              </p>
              {isCfdi && <p className="text-zinc-600">Método de pago: PUE (Una sola exhibición)</p>}
            </div>
          </div>

          {/* Receptor Block */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-lg bg-zinc-50 border border-zinc-200 p-4 text-xs">
            <div>
              <p className="text-[11px] uppercase tracking-wider text-zinc-500 font-semibold">
                Receptor / Cliente
              </p>
              <p className="font-semibold text-zinc-950 mt-1">{receipt.receptorName}</p>
              {isCfdi && (
                <>
                  <p className="text-zinc-700">RFC: {receipt.receptorRfc}</p>
                  <p className="text-zinc-700">
                    Régimen: {receipt.receptorRegimen} · Uso CFDI: {receipt.receptorUsoCfdi}
                  </p>
                </>
              )}
              {isCfdi && receipt.receptorPostalCode && (
                <p className="text-zinc-700">CP Receptor: {receipt.receptorPostalCode}</p>
              )}
            </div>
            {receipt.cfdiUuid && (
              <div className="sm:text-right">
                <p className="text-[11px] uppercase tracking-wider text-zinc-500 font-semibold">
                  Timbre Fiscal Digital (SAT)
                </p>
                <p className="font-mono text-[11px] text-zinc-900 mt-1 break-all">
                  {receipt.cfdiUuid}
                </p>
                <p className="text-[11px] text-zinc-500 mt-1">
                  Estado PAC: {receipt.pacStatus}
                </p>
              </div>
            )}
          </div>

          {/* Line Items */}
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-zinc-300 text-zinc-500">
                <th className="py-2">Cant.</th>
                {isCfdi && <th className="py-2">Clave SAT</th>}
                <th className="py-2">Concepto</th>
                <th className="py-2 text-right">Importe</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200">
              {sale.serviceSubtotalCents > 0 && (
                <tr>
                  <td className="py-2.5">1</td>
                  {isCfdi && <td className="py-2.5 font-mono">53131600</td>}
                  <td className="py-2.5">
                    Servicio de barbería{sale.barberName ? ` (${sale.barberName})` : ""}
                  </td>
                  <td className="py-2.5 text-right font-medium">
                    {formatCurrency(sale.serviceSubtotalCents, tenant.currency, tenant.locale)}
                  </td>
                </tr>
              )}
              {sale.loyaltyDiscountCents>0&&<tr><td className="py-2.5">1</td>{isCfdi && <td/>}<td>Recompensa fidelidad</td><td className="text-right">−{formatCurrency(sale.loyaltyDiscountCents,tenant.currency,tenant.locale)}</td></tr>}
              {sale.items.map((item, idx) => (
                <tr key={idx}>
                  <td className="py-2.5">{item.quantity}</td>
                  {isCfdi && <td className="py-2.5 font-mono">53131600</td>}
                  <td className="py-2.5">{item.name}</td>
                  <td className="py-2.5 text-right font-medium">
                    {formatCurrency(item.lineTotalCents, tenant.currency, tenant.locale)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* Totals + QR */}
          <div className="flex flex-col sm:flex-row items-start sm:items-end justify-between gap-6 border-t border-zinc-200 pt-5">
            <div className="flex items-center gap-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qrDataUrl} alt={isCfdi ? "QR verificación SAT" : "QR del comprobante"} className="h-28 w-28 border border-zinc-200 rounded" />
              <div className="text-[11px] text-zinc-500 max-w-xs">
                <p className="font-semibold text-zinc-800">{isCfdi ? "Verificación digital" : "Copia digital"}</p>
                <p className="mt-0.5">
                  {isCfdi
                    ? "Escanea este código QR para validar el comprobante ante el SAT."
                    : "Escanea este código QR para abrir la copia digital. Este comprobante no es una factura (CFDI)."}
                </p>
              </div>
            </div>

            <div className="w-full sm:w-64 space-y-1.5 text-xs">
              <div className="flex justify-between text-zinc-600">
                <span>Subtotal (base gravable):</span>
                <span>{formatCurrency(receipt.subtotalCents, tenant.currency, tenant.locale)}</span>
              </div>
              <div className="flex justify-between text-zinc-600">
                <span>IVA trasladado (16%):</span>
                <span>{formatCurrency(receipt.ivaCents, tenant.currency, tenant.locale)}</span>
              </div>
              {receipt.tipCents > 0 && (
                <div className="flex justify-between text-zinc-600">
                  <span>Propina:</span>
                  <span>{formatCurrency(receipt.tipCents, tenant.currency, tenant.locale)}</span>
                </div>
              )}
              <div className="flex justify-between text-base font-bold text-zinc-950 border-t border-zinc-300 pt-2">
                <span>Total ({receipt.currency}):</span>
                <span>{formatCurrency(receipt.totalCents, tenant.currency, tenant.locale)}</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
