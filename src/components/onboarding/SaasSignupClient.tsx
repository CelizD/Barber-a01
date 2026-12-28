"use client";
import Link from "next/link";

import { PlanFeatureList } from "@/components/brand/PlanComparison";
import type { CommercialEntitlements } from "@/modules/billing/commercial-catalog";
import { useState } from "react";
import { ArrowRight, Check, Gift } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import { calculateCycleQuote } from "@/modules/billing/pricing";
import type { BillingCycle } from "@/db/schema";

interface PlanOption {
  code: string;
  name: string;
  priceCents: number;
  currency: string;
  maxBarbers: number;
  maxBranches: number;
  maxReceptionists?: number | null;
  photoStorageGb?: number | null;
  entitlements: CommercialEntitlements;
}

export function SaasSignupClient({
  plans,
  trialDays,
  locale,
  initialVoucher,
  initialPlan,
  initialReferralCode = "",
  legal,
}: {
  plans: PlanOption[];
  trialDays: number;
  locale: string;
  initialVoucher: string;
  initialPlan: string;
  initialReferralCode?: string;
  legal: {terms:{id:string;title:string;version:number}|null;privacy:{id:string;title:string;version:number}|null};
}) {
  const [termsAccepted,setTermsAccepted]=useState(false);
  const [privacyRead,setPrivacyRead]=useState(false);
  const [marketing,setMarketing]=useState(false);
  const legalReady=Boolean(legal.terms&&legal.privacy);
  const legalIncomplete=Boolean(legal.terms)!==Boolean(legal.privacy);
  const [cycle, setCycle] = useState<BillingCycle>("MONTHLY");
  const [planCode, setPlanCode] = useState(
    plans.some((p) => p.code === initialPlan) ? initialPlan : (plans[0]?.code ?? "pro"),
  );
  const [shopName, setShopName] = useState("");
  const [slug, setSlug] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [voucherCode, setVoucherCode] = useState(initialVoucher);
  const [voucherInfo, setVoucherInfo] = useState<{
    valid: boolean;
    message: string;
    extraFreeDays?: number;
    finalTotalCents?: number | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selectedPlan = plans.find((p) => p.code === planCode) ?? plans[0];
  const quote = selectedPlan ? calculateCycleQuote(selectedPlan.priceCents, cycle) : null;

  function handleShopNameChange(val: string) {
    setShopName(val);
    const autoSlug = val
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    setSlug(autoSlug);
  }

  async function handleValidateVoucher() {
    if (!voucherCode.trim()) return;
    setVoucherInfo(null);
    const res = await fetch("/api/public/vouchers/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: voucherCode.trim(), planCode, billingCycle: cycle }),
    });
    const data = await res.json();
    if (!res.ok) {
      setVoucherInfo({ valid: false, message: data.error ?? "Código inválido." });
      return;
    }
    setVoucherInfo({
      valid: true,
      message: `Código aplicado: ${data.benefitSummary}`,
      extraFreeDays: data.extraFreeDays,
      finalTotalCents: data.finalTotalCents,
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/public/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shopName,
          slug,
          ownerName,
          ownerEmail,
          phone,
          password,
          planCode,
          billingCycle: cycle,
          expectedPriceCents:selectedPlan?.priceCents,
          legal:legalReady ? {requestId:crypto.randomUUID(),termsId:termsAccepted?legal.terms?.id:undefined,privacyId:privacyRead?legal.privacy?.id:undefined,marketingPrivacyId:legal.privacy?.id,marketing}:undefined,
          voucherCode: voucherCode.trim() || undefined,
          referralCode: initialReferralCode.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "No se pudo completar el registro.");
        return;
      }
      window.location.replace("/dashboard/owner");
    } catch {
      setError("Error de conexión al crear tu barbería.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pt-8 space-y-10">
      {/* Step 1: Billing Cycle Selector */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-white/[0.1]">
        <div>
          <p className="text-xs font-medium text-[#86868b]">1. Elige tu frecuencia de pago</p>
          <p className="text-sm text-[#f5f5f7] mt-0.5">
            Todos los planes incluyen <strong className="text-[#d4b06a]">{trialDays} días gratis</strong> al iniciar.
          </p>
        </div>

        <div className="inline-flex flex-wrap gap-1.5 bg-white/[0.04] p-1 rounded-full border border-white/[0.09]">
          {(
            [
              { id: "MONTHLY", label: "Mensual" },
              { id: "SEMIANNUAL", label: "6 Meses · 1 mes al 50%" },
              { id: "ANNUAL", label: "Anual · 2 meses gratis" },
            ] as const
          ).map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                setCycle(c.id);
                setVoucherInfo(null);
              }}
              className={`px-4 py-2 rounded-full text-xs font-medium transition-colors ${
                cycle === c.id
                  ? "bg-[#f5f5f7] text-black font-semibold"
                  : "text-[#86868b] hover:text-[#f5f5f7]"
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {/* Step 2: Plan Comparison (Clean Hairline Columns — No AI Cards) */}
      <div className="border-y border-white/[0.1] grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-white/[0.1]">
        {plans.map((p) => {
          const q = calculateCycleQuote(p.priceCents, cycle);
          const selected = p.code === planCode;
          return (
            <button
              key={p.code}
              type="button"
              onClick={() => {
                setPlanCode(p.code);
                setVoucherInfo(null);
              }}
              className={`p-6 text-left transition-colors flex flex-col justify-between ${
                selected ? "bg-white/[0.05]" : "hover:bg-white/[0.02]"
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-base font-semibold tracking-[-0.02em] text-[#f5f5f7]">
                    {p.name}
                  </span>
                  {selected && (
                    <span className="text-[11px] font-medium text-[#d4b06a]">Seleccionado</span>
                  )}
                </div>

                <div className="mt-4">
                  <span className="text-3xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums">
                    {formatCurrency(q.effectiveMonthlyCents, p.currency, locale)}
                  </span>
                  <span className="text-xs text-[#86868b]"> / mes eq.</span>
                </div>

                <p className="text-xs text-[#86868b] mt-1 tabular-nums">
                  {cycle === "MONTHLY"
                    ? `Pago mensual después de ${trialDays} días gratis`
                    : `Total ${q.months} meses: ${formatCurrency(q.billedTotalCents, p.currency, locale)}`}
                </p>
                {q.savingsCents > 0 && (
                  <p className="text-xs text-[#d4b06a] font-medium mt-1 tabular-nums">
                    Ahorras {formatCurrency(q.savingsCents, p.currency, locale)} ({q.badge})
                  </p>
                )}

                <ul className="mt-5 space-y-2 text-xs text-[#86868b]">
                  <li className="flex items-center gap-2 text-[#f5f5f7]/90">
                    <Check className="h-3.5 w-3.5 text-[#d4b06a]" />
                    Hasta {p.maxBarbers} barberos · {p.maxBranches}{" "}
                    {p.maxBranches === 1 ? "sucursal" : "sucursales"}
                  </li>
                  {p.maxReceptionists != null && <li>Hasta {p.maxReceptionists} cuentas de recepción</li>}
                  {p.photoStorageGb != null && <li>{p.photoStorageGb} GB de almacenamiento de fotos</li>}
                </ul>
                <div className="mt-4"><PlanFeatureList entitlements={p.entitlements} /></div>
              </div>
            </button>
          );
        })}
      </div>

      <p className="text-xs text-[#a19d94]">Las cuotas de fotos incluyen portafolio y perfiles de barberos. Pro y Enterprise comparten módulos avanzados; la diferencia es la capacidad. Las funciones no incluidas requieren otro plan.</p>

      {/* Step 3: Registration Form + Voucher Redemption */}
      <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-10">
        <div className="lg:col-span-7 space-y-4">
          <h2 className="text-xl font-semibold tracking-[-0.025em]">
            2. Datos de tu barbería y cuenta de Dueño
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-[#86868b] mb-1.5">Nombre de la barbería</label>
              <input
                required
                value={shopName}
                onChange={(e) => handleShopNameChange(e.target.value)}
                placeholder="Ej. Imperial Cuts Studio"
                className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#86868b] mb-1.5">
                URL de citas (cita-barber.vorantheus.com/...)
              </label>
              <input
                required
                value={slug}
                onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                placeholder="imperial-cuts"
                className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-[#86868b] mb-1.5">Tu nombre completo</label>
              <input
                required
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder="Carlos Méndez"
                className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#86868b] mb-1.5">WhatsApp / Teléfono</label>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+52 55 1234 5678"
                className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-[#86868b] mb-1.5">Correo electrónico</label>
              <input
                type="email"
                required
                value={ownerEmail}
                onChange={(e) => setOwnerEmail(e.target.value)}
                placeholder="dueno@tubarberia.com"
                className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#86868b] mb-1.5">
                Contraseña (mín. 10 chars, Mayús + número + símbolo)
              </label>
              <input
                type="password"
                required
                minLength={10}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Ej. BarberPro#2026"
                className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>
          </div>

          {/* Optional Gift Card / Voucher */}
          <div className="pt-4 border-t border-white/[0.08]">
            <label className="block text-xs text-[#86868b] mb-1.5 flex items-center gap-1.5">
              <Gift className="h-3.5 w-3.5 text-[#d4b06a]" />
              ¿Tienes una tarjeta de regalo o código promocional? (Opcional)
            </label>
            <div className="flex gap-2">
              <input
                value={voucherCode}
                onChange={(e) => setVoucherCode(e.target.value.toUpperCase())}
                placeholder="VOR-XXXX-XXXX"
                className="input-dark flex-1 rounded-xl px-3.5 py-2.5 text-sm font-mono uppercase"
              />
              <button
                type="button"
                onClick={handleValidateVoucher}
                className="btn-ghost px-4 py-2.5 rounded-full text-xs"
              >
                Validar código
              </button>
            </div>
            {voucherInfo && (
              <p
                className={`text-xs mt-2 ${voucherInfo.valid ? "text-emerald-400" : "text-red-400"}`}
              >
                {voucherInfo.message}
              </p>
            )}
          </div>
        </div>

        {/* Summary Column */}
        <div className="lg:col-span-5 lg:border-l lg:border-white/[0.1] lg:pl-8 space-y-5">
          <h3 className="text-base font-semibold tracking-[-0.02em]">Resumen de tu prueba</h3>
          <div className="divide-y divide-white/[0.08] border-y border-white/[0.08] text-xs">
            <div className="py-3 flex justify-between">
              <span className="text-[#86868b]">Plan seleccionado</span>
              <span className="font-medium text-[#f5f5f7]">{selectedPlan?.name}</span>
            </div>
            <div className="py-3 flex justify-between">
              <span className="text-[#86868b]">Ciclo de pago</span>
              <span className="font-medium text-[#f5f5f7]">{quote?.label}</span>
            </div>
            <div className="py-3 flex justify-between">
              <span className="text-[#86868b]">Días gratis incluidos</span>
              <span className="font-semibold text-[#d4b06a] tabular-nums">
                {trialDays + (voucherInfo?.extraFreeDays ?? 0)} días
              </span>
            </div>
            <div className="py-3 flex justify-between">
              <span className="text-[#86868b]">Pagas hoy</span>
              <span className="font-semibold text-emerald-400 tabular-nums">
                {formatCurrency(0, selectedPlan?.currency ?? "MXN", locale)}
              </span>
            </div>
            {quote && (
              <div className="py-3 flex justify-between">
                <span className="text-[#86868b]">Primer pago al terminar la prueba</span>
                <span className="font-medium text-[#f5f5f7] tabular-nums">
                  {formatCurrency(
                    voucherInfo?.valid && voucherInfo.finalTotalCents !== null && voucherInfo.finalTotalCents !== undefined
                      ? voucherInfo.finalTotalCents
                      : quote.billedTotalCents,
                    selectedPlan?.currency ?? "MXN",
                    locale,
                  )}
                </span>
              </div>
            )}
          </div>

          <p className="text-xs text-[#86868b]">
            No pedimos tarjeta. No se realiza ningún cargo automático. Al terminar tu prueba te contactaremos para
            acordar la forma de pago.
          </p>

          {error && (
            <div className="border-y border-red-500/30 bg-red-500/[0.08] px-3.5 py-2.5 text-xs text-red-300">
              {error}
            </div>
          )}

          {legalReady&&<div className="space-y-3 text-sm">
            <label className="block"><input type="checkbox" required checked={termsAccepted} onChange={e=>setTermsAccepted(e.target.checked)}/> Acepto los <Link className="underline" href={`/legal/terminos?version=${legal.terms?.id}`} target="_blank" rel="noopener noreferrer">términos v{legal.terms?.version}</Link>.</label>
            <label className="block"><input type="checkbox" required checked={privacyRead} onChange={e=>setPrivacyRead(e.target.checked)}/> He leído el <Link className="underline" href={`/legal/privacidad?version=${legal.privacy?.id}`} target="_blank" rel="noopener noreferrer">aviso de privacidad v{legal.privacy?.version}</Link>.</label>
            <label className="block"><input type="checkbox" checked={marketing} onChange={e=>setMarketing(e.target.checked)}/> Autorizo marketing de BARBERTHEUS (opcional).</label>
          </div>}
          {legalIncomplete&&<p role="status">Registro temporalmente no disponible hasta publicar ambos documentos.</p>}
          <button
            type="submit"
            disabled={busy||legalIncomplete||(legalReady&&(!termsAccepted||!privacyRead))}
            className="btn-apple-white w-full py-3 rounded-full text-sm flex items-center justify-center gap-2 disabled:opacity-45"
          >
            {busy ? "Creando tu barbería..." : `Empezar ${trialDays} días gratis`}
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </form>
    </div>
  );
}
