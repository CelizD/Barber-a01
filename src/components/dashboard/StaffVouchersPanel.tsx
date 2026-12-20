"use client";

import { useEffect, useState } from "react";
import { Copy, Gift, KeyRound, Printer, QrCode } from "lucide-react";

interface VoucherRow {
  id: string;
  code: string;
  campaignName: string | null;
  type: "FREE_MONTHS" | "PERCENT_DISCOUNT" | "FIXED_CREDIT";
  freeMonths: number;
  discountPercent: number;
  fixedCreditCents: number;
  planCode: string | null;
  maxRedemptions: number;
  redemptionsCount: number;
  expiresAt: string | null;
  isActive: boolean;
  recipientLabel: string | null;
  createdAt: string;
}

export function StaffVouchersPanel() {
  const [vouchers, setVouchers] = useState<VoucherRow[]>([]);
  const [subMode, setSubMode] = useState<"vouchers" | "express">("vouchers");
  const [quantity, setQuantity] = useState(1);
  const [prefix, setPrefix] = useState("VOR");
  const [campaignName, setCampaignName] = useState("");
  const [type, setType] = useState<"FREE_MONTHS" | "PERCENT_DISCOUNT">("FREE_MONTHS");
  const [freeMonths, setFreeMonths] = useState(1);
  const [discountPercent, setDiscountPercent] = useState(50);
  const [planCode, setPlanCode] = useState("");
  const [maxRedemptions, setMaxRedemptions] = useState(1);
  const [recipientLabel, setRecipientLabel] = useState("");
  const [expiresInDays, setExpiresInDays] = useState(90);

  // Express client credentials
  const [shopName, setShopName] = useState("");
  const [slug, setSlug] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [expressPlan, setExpressPlan] = useState("pro");
  const [expressMonths, setExpressMonths] = useState(1);
  const [provisioned, setProvisioned] = useState<{
    shopName: string;
    slug: string;
    email: string;
    temporaryPassword: string;
    freeUntil: string;
  } | null>(null);

  const [qrPreview, setQrPreview] = useState<{ code: string; qrDataUrl: string } | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function loadVouchers() {
    const res = await fetch("/api/admin/vouchers");
    if (res.ok) {
      const data = await res.json();
      setVouchers(data.vouchers ?? []);
    }
  }

  useEffect(() => {
    void loadVouchers();
  }, []);

  async function handleCreateVouchers(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/vouchers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "vouchers",
          quantity,
          prefix,
          campaignName: campaignName || undefined,
          type,
          freeMonths,
          discountPercent,
          planCode: planCode || undefined,
          maxRedemptions,
          recipientLabel: recipientLabel || undefined,
          expiresInDays,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error ?? "No se pudieron generar los códigos.");
        return;
      }
      setFeedback(`Generados ${data.count} códigos correctamente.`);
      if (data.firstQrDataUrl && data.vouchers?.[0]) {
        setQrPreview({ code: data.vouchers[0].code, qrDataUrl: data.firstQrDataUrl });
      }
      await loadVouchers();
    } finally {
      setBusy(false);
    }
  }

  async function handleExpressProvision(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    setProvisioned(null);
    try {
      const res = await fetch("/api/admin/vouchers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "express_credentials",
          shopName,
          slug,
          ownerName,
          ownerEmail,
          planCode: expressPlan,
          freeMonths: expressMonths,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error ?? "No se pudo aprovisionar el cliente.");
        return;
      }
      setProvisioned(data.credentials);
      setShopName("");
      setSlug("");
      setOwnerName("");
      setOwnerEmail("");
    } finally {
      setBusy(false);
    }
  }

  async function handleShowQr(code: string) {
    const res = await fetch(`/api/admin/vouchers?qrCode=${encodeURIComponent(code)}`);
    if (res.ok) {
      const data = await res.json();
      setQrPreview(data);
    }
  }

  async function handleToggle(id: string, isActive: boolean) {
    await fetch("/api/admin/vouchers", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, isActive }),
    });
    await loadVouchers();
  }

  return (
    <div className="space-y-8">
      <div className="pb-4 border-b border-white/[0.1] flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-[-0.025em]">
            Vouchers, Tarjetas de Regalo 2.0 y Credenciales Express
          </h2>
          <p className="text-xs text-[#86868b] mt-1">
            Genera códigos individuales o lotes masivos (10/50/100) con QR imprimible o entrega
            credenciales listas para un cliente nuevo.
          </p>
        </div>

        <div className="inline-flex gap-1.5 bg-white/[0.04] p-1 rounded-full border border-white/[0.09]">
          <button
            type="button"
            onClick={() => setSubMode("vouchers")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium flex items-center gap-1.5 ${
              subMode === "vouchers" ? "bg-[#f5f5f7] text-black font-semibold" : "text-[#86868b]"
            }`}
          >
            <Gift className="h-3.5 w-3.5" />
            Tarjetas y Códigos
          </button>
          <button
            type="button"
            onClick={() => setSubMode("express")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium flex items-center gap-1.5 ${
              subMode === "express" ? "bg-[#f5f5f7] text-black font-semibold" : "text-[#86868b]"
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            Crear Credenciales Express
          </button>
        </div>
      </div>

      {feedback && (
        <div className="border-y border-[#d4b06a]/30 bg-[#d4b06a]/[0.07] px-4 py-2.5 text-xs text-[#e6c88a]">
          {feedback}
        </div>
      )}

      {subMode === "vouchers" ? (
        <form onSubmit={handleCreateVouchers} className="grid grid-cols-1 md:grid-cols-3 gap-4 pb-6 border-b border-white/[0.1]">
          <div>
            <label className="block text-xs text-[#86868b] mb-1">Cantidad (lote masivo 1–200)</label>
            <input
              type="number"
              min={1}
              max={200}
              value={quantity}
              onChange={(e) => setQuantity(Number(e.target.value))}
              className="input-dark w-full rounded-xl px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-[#86868b] mb-1">Tipo de beneficio</label>
            <select
              value={type}
              onChange={(e) => setType(e.target.value as "FREE_MONTHS" | "PERCENT_DISCOUNT")}
              className="input-dark w-full rounded-xl px-3 py-2 text-sm"
            >
              <option value="FREE_MONTHS">Meses gratis (Tarjeta de regalo)</option>
              <option value="PERCENT_DISCOUNT">% de descuento</option>
            </select>
          </div>
          {type === "FREE_MONTHS" ? (
            <div>
              <label className="block text-xs text-[#86868b] mb-1">Meses gratis</label>
              <input
                type="number"
                min={1}
                max={24}
                value={freeMonths}
                onChange={(e) => setFreeMonths(Number(e.target.value))}
                className="input-dark w-full rounded-xl px-3 py-2 text-sm"
              />
            </div>
          ) : (
            <div>
              <label className="block text-xs text-[#86868b] mb-1">% Descuento</label>
              <input
                type="number"
                min={5}
                max={100}
                value={discountPercent}
                onChange={(e) => setDiscountPercent(Number(e.target.value))}
                className="input-dark w-full rounded-xl px-3 py-2 text-sm"
              />
            </div>
          )}

          <div>
            <label className="block text-xs text-[#86868b] mb-1">Prefijo / Campaña</label>
            <div className="flex gap-2">
              <input
                value={prefix}
                onChange={(e) => setPrefix(e.target.value.toUpperCase())}
                placeholder="VOR"
                className="input-dark w-24 rounded-xl px-3 py-2 text-sm font-mono uppercase"
              />
              <input
                value={campaignName}
                onChange={(e) => setCampaignName(e.target.value)}
                placeholder="Lanzamiento Q1"
                className="input-dark flex-1 rounded-xl px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-[#86868b] mb-1">Plan específico (opcional)</label>
            <select
              value={planCode}
              onChange={(e) => setPlanCode(e.target.value)}
              className="input-dark w-full rounded-xl px-3 py-2 text-sm"
            >
              <option value="">Cualquier plan</option>
              <option value="starter">Starter</option>
              <option value="pro">Pro</option>
              <option value="enterprise">Enterprise</option>
            </select>
          </div>

          <div>
            <label className="block text-xs text-[#86868b] mb-1">Usos máx. / Vigencia (días)</label>
            <div className="flex gap-2">
              <input
                type="number"
                min={1}
                value={maxRedemptions}
                onChange={(e) => setMaxRedemptions(Number(e.target.value))}
                className="input-dark w-1/2 rounded-xl px-3 py-2 text-sm"
              />
              <input
                type="number"
                min={1}
                value={expiresInDays}
                onChange={(e) => setExpiresInDays(Number(e.target.value))}
                className="input-dark w-1/2 rounded-xl px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="md:col-span-2">
            <label className="block text-xs text-[#86868b] mb-1">Destinatario / Nota (opcional)</label>
            <input
              value={recipientLabel}
              onChange={(e) => setRecipientLabel(e.target.value)}
              placeholder="Ej. Cortesía Barbería Roma"
              className="input-dark w-full rounded-xl px-3 py-2 text-sm"
            />
          </div>

          <div className="flex items-end">
            <button
              type="submit"
              disabled={busy}
              className="btn-apple-white w-full py-2.5 rounded-full text-xs"
            >
              {busy ? "Generando..." : `Generar ${quantity} ${quantity === 1 ? "código" : "códigos"}`}
            </button>
          </div>
        </form>
      ) : (
        <form onSubmit={handleExpressProvision} className="grid grid-cols-1 md:grid-cols-3 gap-4 pb-6 border-b border-white/[0.1]">
          <input
            required
            value={shopName}
            onChange={(e) => {
              setShopName(e.target.value);
              setSlug(
                e.target.value
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, "-")
                  .replace(/^-+|-+$/g, ""),
              );
            }}
            placeholder="Nombre de la barbería"
            className="input-dark rounded-xl px-3.5 py-2.5 text-sm"
          />
          <input
            required
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
            placeholder="slug-barberia"
            className="input-dark rounded-xl px-3.5 py-2.5 text-sm font-mono"
          />
          <input
            required
            value={ownerName}
            onChange={(e) => setOwnerName(e.target.value)}
            placeholder="Nombre del dueño"
            className="input-dark rounded-xl px-3.5 py-2.5 text-sm"
          />
          <input
            type="email"
            required
            value={ownerEmail}
            onChange={(e) => setOwnerEmail(e.target.value)}
            placeholder="dueno@correo.com"
            className="input-dark rounded-xl px-3.5 py-2.5 text-sm"
          />
          <div className="flex gap-2">
            <select
              value={expressPlan}
              onChange={(e) => setExpressPlan(e.target.value)}
              className="input-dark w-1/2 rounded-xl px-3 py-2.5 text-sm"
            >
              <option value="starter">Starter</option>
              <option value="pro">Pro</option>
              <option value="enterprise">Enterprise</option>
            </select>
            <input
              type="number"
              min={0}
              max={24}
              value={expressMonths}
              onChange={(e) => setExpressMonths(Number(e.target.value))}
              title="Meses gratis adicionales"
              className="input-dark w-1/2 rounded-xl px-3 py-2.5 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="btn-gold py-2.5 rounded-full text-xs"
          >
            {busy ? "Aprovisionando..." : "Crear cuenta y credenciales"}
          </button>
        </form>
      )}

      {provisioned && (
        <div className="border-y border-emerald-500/35 bg-emerald-500/[0.06] py-5 px-4 space-y-2 text-xs">
          <p className="font-semibold text-emerald-300">
            Credenciales creadas para {provisioned.shopName} (guárdalas y entrégalas al cliente):
          </p>
          <p>
            Panel SaaS: <span className="font-mono text-[#f5f5f7]">https://barber.vorantheus.com/login</span>
          </p>
          <p>
            Correo: <span className="font-mono text-[#f5f5f7] select-all">{provisioned.email}</span>
          </p>
          <p>
            Contraseña temporal:{" "}
            <span className="font-mono text-[#e6c88a] select-all">
              {provisioned.temporaryPassword}
            </span>
          </p>
          <p className="text-[#86868b]">
            Acceso gratuito vigente hasta: {new Date(provisioned.freeUntil).toLocaleDateString("es-MX")}
          </p>
        </div>
      )}

      {qrPreview && (
        <div className="border-y border-white/[0.12] py-5 flex flex-col sm:flex-row items-center justify-between gap-6">
          <div className="flex items-center gap-5">
            <div className="p-2 bg-white rounded-xl">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qrPreview.qrDataUrl} alt={`QR ${qrPreview.code}`} className="h-28 w-28" />
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-[0.18em] text-[#d4b06a]">
                Tarjeta de Regalo Vorantheus
              </p>
              <p className="font-mono text-xl font-semibold text-[#f5f5f7] mt-1 select-all">
                {qrPreview.code}
              </p>
              <p className="text-xs text-[#86868b] mt-1">
                Escanea el QR para abrir /registro con el código precargado.
              </p>
            </div>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="btn-ghost px-3.5 py-2 rounded-full text-xs flex items-center gap-1.5"
            >
              <Printer className="h-3.5 w-3.5" />
              Imprimir / PDF
            </button>
            <button
              type="button"
              onClick={() => setQrPreview(null)}
              className="text-xs text-[#86868b] px-2"
            >
              Cerrar
            </button>
          </div>
        </div>
      )}

      {/* Vouchers History List */}
      <div className="border-b border-white/[0.1] divide-y divide-white/[0.08]">
        {vouchers.length === 0 ? (
          <p className="py-8 text-xs text-[#86868b]">Aún no has creado tarjetas ni vouchers SaaS.</p>
        ) : (
          vouchers.map((v) => (
            <div
              key={v.id}
              className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
            >
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="font-mono font-semibold text-[#f5f5f7] select-all">{v.code}</span>
                  <span className="text-[#d4b06a]">
                    {v.type === "FREE_MONTHS"
                      ? `${v.freeMonths} ${v.freeMonths === 1 ? "mes gratis" : "meses gratis"}`
                      : `${v.discountPercent}% desc.`}
                  </span>
                  {v.campaignName && <span className="text-[#86868b]">· {v.campaignName}</span>}
                  {v.recipientLabel && <span className="text-[#86868b]">· {v.recipientLabel}</span>}
                </div>
                <p className="text-[11px] text-[#86868b] mt-0.5 tabular-nums">
                  Canjes: {v.redemptionsCount}/{v.maxRedemptions}
                  {v.planCode ? ` · Solo ${v.planCode.toUpperCase()}` : " · Todos los planes"}
                  {v.expiresAt ? ` · Vence ${new Date(v.expiresAt).toLocaleDateString("es-MX")}` : ""}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => navigator.clipboard?.writeText(v.code)}
                  className="btn-ghost px-2.5 py-1 rounded-full text-[11px] flex items-center gap-1"
                >
                  <Copy className="h-3 w-3" />
                  Copiar
                </button>
                <button
                  type="button"
                  onClick={() => handleShowQr(v.code)}
                  className="btn-ghost px-2.5 py-1 rounded-full text-[11px] flex items-center gap-1"
                >
                  <QrCode className="h-3 w-3" />
                  QR
                </button>
                <button
                  type="button"
                  onClick={() => handleToggle(v.id, !v.isActive)}
                  className={`px-2.5 py-1 rounded-full text-[11px] border ${
                    v.isActive
                      ? "border-emerald-500/30 text-emerald-300"
                      : "border-white/15 text-[#86868b]"
                  }`}
                >
                  {v.isActive ? "Activo" : "Inactivo"}
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
