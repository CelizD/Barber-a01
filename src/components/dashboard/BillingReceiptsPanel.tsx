"use client";

import { useState } from "react";
import { Download, ExternalLink, FileText, Mail, MessageSquare, Printer, ShieldCheck } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import { SAT_REGIMENES, SAT_USOS_CFDI } from "@/modules/receipts/catalogs";
import type { FiscalProfileView, ReceiptListItem } from "@/modules/receipts/service";

interface SaleOption {
  id: string;
  totalCents: number;
  paymentMethod: string;
  clientName: string | null;
  createdAt: string;
}

interface Props {
  currency: string;
  locale: string;
  sales: SaleOption[];
  initialFiscalProfile: FiscalProfileView | null;
  initialReceipts: ReceiptListItem[];
}

export function BillingReceiptsPanel({
  currency,
  locale,
  sales,
  initialFiscalProfile,
  initialReceipts,
}: Props) {
  const [fiscalProfile, setFiscalProfile] = useState<FiscalProfileView | null>(initialFiscalProfile);
  const [receipts, setReceipts] = useState<ReceiptListItem[]>(initialReceipts);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Fiscal profile form
  const [rfc, setRfc] = useState(initialFiscalProfile?.rfc ?? "");
  const [razonSocial, setRazonSocial] = useState(initialFiscalProfile?.razonSocial ?? "");
  const [regimenFiscal, setRegimenFiscal] = useState(initialFiscalProfile?.regimenFiscal ?? "626");
  const [postalCode, setPostalCode] = useState(initialFiscalProfile?.postalCode ?? "");
  const [serie, setSerie] = useState(initialFiscalProfile?.serie ?? "VRN");
  const [savingProfile, setSavingProfile] = useState(false);

  // Issue receipt form
  const [selectedSaleId, setSelectedSaleId] = useState(sales[0]?.id ?? "");
  const [receiptType, setReceiptType] = useState<"TICKET" | "CFDI_4_0">("TICKET");
  const [receptorRfc, setReceptorRfc] = useState("XAXX010101000");
  const [receptorName, setReceptorName] = useState("PUBLICO EN GENERAL");
  const [receptorRegimen, setReceptorRegimen] = useState("616");
  const [receptorUsoCfdi, setReceptorUsoCfdi] = useState("S01");
  const [receptorPostalCode, setReceptorPostalCode] = useState(initialFiscalProfile?.postalCode ?? "06600");
  const [receptorEmail, setReceptorEmail] = useState("");
  const [receptorPhone, setReceptorPhone] = useState("");
  const [sendEmail, setSendEmail] = useState(false);
  const [sendWhatsapp, setSendWhatsapp] = useState(false);
  const [issuing, setIssuing] = useState(false);

  async function handleSaveFiscalProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/receipts/fiscal-profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rfc, razonSocial, regimenFiscal, postalCode, serie }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error ?? "Error al guardar el perfil fiscal");
        return;
      }
      setFiscalProfile(data.profile);
      setFeedback("Perfil fiscal SAT guardado correctamente.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleIssueReceipt(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedSaleId) {
      setFeedback("Selecciona una venta registrada en Caja POS para emitir el comprobante.");
      return;
    }
    setIssuing(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/receipts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          posSaleId: selectedSaleId,
          receiptType,
          receptorRfc,
          receptorName,
          receptorRegimen,
          receptorUsoCfdi,
          receptorPostalCode,
          receptorEmail,
          receptorPhone,
          sendEmail,
          sendWhatsapp,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error ?? "No se pudo emitir el comprobante");
        return;
      }
      setReceipts(data.receipts ?? []);
      setFeedback(
        `${receiptType === "CFDI_4_0" ? "Factura CFDI 4.0" : "Ticket"} ${data.receipt.folio} emitido. Listo para imprimir en 80mm/PDF.`,
      );
    } finally {
      setIssuing(false);
    }
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2.5 text-xs text-[#dfbe7a]">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Issue Ticket / CFDI 4.0 */}
        <form onSubmit={handleIssueReceipt} className="lg:col-span-7 surface-card rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-serif text-2xl font-semibold flex items-center gap-2">
              <FileText className="h-5 w-5 text-[#c9a45c]" />
              Emitir Ticket 80mm o Factura CFDI 4.0
            </h2>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => setReceiptType("TICKET")}
                className={`px-3 py-1.5 rounded-md text-xs font-medium ${
                  receiptType === "TICKET" ? "btn-gold" : "btn-ghost text-[#a19d94]"
                }`}
              >
                Ticket 80mm / PDF
              </button>
              <button
                type="button"
                onClick={() => setReceiptType("CFDI_4_0")}
                className={`px-3 py-1.5 rounded-md text-xs font-medium ${
                  receiptType === "CFDI_4_0" ? "btn-gold" : "btn-ghost text-[#a19d94]"
                }`}
              >
                Factura CFDI 4.0
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs text-[#a19d94] mb-1">Venta de Caja POS *</label>
            <select
              required
              value={selectedSaleId}
              onChange={(e) => setSelectedSaleId(e.target.value)}
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            >
              {sales.length === 0 ? (
                <option value="">— Primero registra una venta en Caja y Pagos —</option>
              ) : (
                sales.map((s) => (
                  <option key={s.id} value={s.id}>
                    {new Date(s.createdAt).toLocaleDateString(locale)} ·{" "}
                    {formatCurrency(s.totalCents, currency, locale)} · {s.paymentMethod}
                    {s.clientName ? ` · ${s.clientName}` : ""}
                  </option>
                ))
              )}
            </select>
          </div>

          {receiptType === "CFDI_4_0" && (
            <div className="space-y-3 rounded-lg border border-white/[0.08] bg-[#111115] p-4">
              <p className="text-xs font-semibold text-[#dfbe7a]">Datos fiscales del receptor (SAT)</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-[#a19d94] mb-1">RFC Receptor *</label>
                  <input
                    required
                    value={receptorRfc}
                    onChange={(e) => setReceptorRfc(e.target.value.toUpperCase())}
                    placeholder="XAXX010101000"
                    className="input-dark w-full rounded-md px-3 py-1.5 text-xs font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#a19d94] mb-1">Razón Social / Nombre *</label>
                  <input
                    required
                    value={receptorName}
                    onChange={(e) => setReceptorName(e.target.value.toUpperCase())}
                    placeholder="PUBLICO EN GENERAL"
                    className="input-dark w-full rounded-md px-3 py-1.5 text-xs uppercase"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] text-[#a19d94] mb-1">Régimen Receptor</label>
                  <select
                    value={receptorRegimen}
                    onChange={(e) => setReceptorRegimen(e.target.value)}
                    className="input-dark w-full rounded-md px-2.5 py-1.5 text-xs"
                  >
                    {SAT_REGIMENES.map((r) => (
                      <option key={r.code} value={r.code}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-[#a19d94] mb-1">Uso CFDI</label>
                  <select
                    value={receptorUsoCfdi}
                    onChange={(e) => setReceptorUsoCfdi(e.target.value)}
                    className="input-dark w-full rounded-md px-2.5 py-1.5 text-xs"
                  >
                    {SAT_USOS_CFDI.map((u) => (
                      <option key={u.code} value={u.code}>
                        {u.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-[#a19d94] mb-1">CP Receptor</label>
                  <input
                    value={receptorPostalCode}
                    onChange={(e) => setReceptorPostalCode(e.target.value)}
                    placeholder="06600"
                    maxLength={5}
                    className="input-dark w-full rounded-md px-3 py-1.5 text-xs"
                  />
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Correo del cliente (opcional)</label>
              <input
                type="email"
                value={receptorEmail}
                onChange={(e) => setReceptorEmail(e.target.value)}
                placeholder="cliente@correo.com"
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">WhatsApp del cliente (opcional)</label>
              <input
                value={receptorPhone}
                onChange={(e) => setReceptorPhone(e.target.value)}
                placeholder="+52 55 1234 5678"
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-4 text-xs text-[#a19d94]">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={sendEmail}
                onChange={(e) => setSendEmail(e.target.checked)}
              />
              <span>Enviar comprobante por correo</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={sendWhatsapp}
                onChange={(e) => setSendWhatsapp(e.target.checked)}
              />
              <span>Enviar enlace por WhatsApp</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={issuing || sales.length === 0}
            className="btn-gold w-full py-2.5 rounded-md text-sm"
          >
            {issuing
              ? "Emitiendo comprobante..."
              : receiptType === "CFDI_4_0"
                ? "Timbrar y emitir CFDI 4.0 (XML + PDF)"
                : "Generar Ticket Térmico 80mm / PDF"}
          </button>
        </form>

        {/* Emitter Fiscal Profile */}
        <form
          onSubmit={handleSaveFiscalProfile}
          className="lg:col-span-5 surface-card rounded-xl p-6 space-y-3.5 h-fit"
        >
          <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-[#c9a45c]" />
            Perfil Fiscal Emisor (SAT México)
          </h3>
          <p className="text-xs text-[#a19d94]">
            {fiscalProfile
              ? `Configurado · Siguiente folio: ${fiscalProfile.serie}-${String(fiscalProfile.nextFolio).padStart(4, "0")}`
              : "Configura tu RFC y razón social para timbrar facturas CFDI 4.0."}
          </p>

          <div>
            <label className="block text-xs text-[#a19d94] mb-1">RFC Emisor *</label>
            <input
              required
              value={rfc}
              onChange={(e) => setRfc(e.target.value.toUpperCase())}
              placeholder="Ej. VBC240101AB1"
              className="input-dark w-full rounded-md px-3 py-2 text-sm font-mono uppercase"
            />
          </div>
          <div>
            <label className="block text-xs text-[#a19d94] mb-1">Razón Social *</label>
            <input
              required
              value={razonSocial}
              onChange={(e) => setRazonSocial(e.target.value.toUpperCase())}
              placeholder="VORANTHEUS BARBER CLUB SA DE CV"
              className="input-dark w-full rounded-md px-3 py-2 text-sm uppercase"
            />
          </div>
          <div>
            <label className="block text-xs text-[#a19d94] mb-1">Régimen Fiscal *</label>
            <select
              value={regimenFiscal}
              onChange={(e) => setRegimenFiscal(e.target.value)}
              className="input-dark w-full rounded-md px-3 py-2 text-xs"
            >
              {SAT_REGIMENES.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">CP Expedición *</label>
              <input
                required
                maxLength={5}
                value={postalCode}
                onChange={(e) => setPostalCode(e.target.value)}
                placeholder="06600"
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Serie</label>
              <input
                maxLength={10}
                value={serie}
                onChange={(e) => setSerie(e.target.value.toUpperCase())}
                placeholder="VRN"
                className="input-dark w-full rounded-md px-3 py-2 text-sm font-mono uppercase"
              />
            </div>
          </div>

          <button type="submit" disabled={savingProfile} className="btn-ghost w-full py-2.5 rounded-md text-xs font-semibold">
            {savingProfile ? "Guardando..." : "Guardar perfil fiscal SAT"}
          </button>
        </form>
      </div>

      {/* Emitted Receipts List */}
      <div className="surface-card rounded-xl p-6 space-y-4">
        <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
          <Printer className="h-5 w-5 text-[#c9a45c]" />
          Comprobantes emitidos ({receipts.length})
        </h3>
        {receipts.length === 0 ? (
          <p className="text-sm text-[#a19d94]">Aún no se han emitido tickets ni facturas CFDI.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] text-[#a19d94]">
                  <th className="py-2.5 pr-3">Folio</th>
                  <th className="py-2.5 pr-3">Tipo</th>
                  <th className="py-2.5 pr-3">Receptor</th>
                  <th className="py-2.5 pr-3">Total (IVA inc.)</th>
                  <th className="py-2.5 pr-3">Envío</th>
                  <th className="py-2.5 text-right">Descargas</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {receipts.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 pr-3 font-mono font-semibold text-[#dfbe7a]">{r.folio}</td>
                    <td className="py-3 pr-3">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-medium ${
                          r.receiptType === "CFDI_4_0"
                            ? "bg-[#c9a45c]/20 text-[#dfbe7a]"
                            : "bg-white/10 text-[#f4f1ea]"
                        }`}
                      >
                        {r.receiptType === "CFDI_4_0" ? "CFDI 4.0" : "Ticket 80mm"}
                      </span>
                    </td>
                    <td className="py-3 pr-3">
                      <p className="text-[#f4f1ea]">{r.receptorName}</p>
                      <p className="text-[11px] text-[#a19d94] font-mono">{r.receptorRfc}</p>
                    </td>
                    <td className="py-3 pr-3 font-medium">
                      {formatCurrency(r.totalCents, r.currency, locale)}
                    </td>
                    <td className="py-3 pr-3">
                      <div className="flex items-center gap-2 text-[#a19d94]">
                        {r.sentViaEmail && (
                          <span title="Enviado por correo" className="text-emerald-300">
                            <Mail className="h-3.5 w-3.5" />
                          </span>
                        )}
                        {r.sentViaWhatsapp && (
                          <span title="Enviado por WhatsApp" className="text-emerald-300">
                            <MessageSquare className="h-3.5 w-3.5" />
                          </span>
                        )}
                        {!r.sentViaEmail && !r.sentViaWhatsapp && <span>—</span>}
                      </div>
                    </td>
                    <td className="py-3 text-right">
                      <div className="inline-flex items-center gap-3">
                        <a
                          href={`/receipt/${r.shareToken}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[#dfbe7a] hover:underline inline-flex items-center gap-1"
                        >
                          80mm / PDF
                          <ExternalLink className="h-3 w-3" />
                        </a>
                        {r.receiptType === "CFDI_4_0" && (
                          <a
                            href={`/api/receipts/${r.shareToken}/xml`}
                            className="text-[#a19d94] hover:text-[#f4f1ea] inline-flex items-center gap-1"
                          >
                            XML
                            <Download className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
