"use client";

import { useEffect, useState } from "react";
import { GB_BYTES, photoUsageLabel, commercialFeatures, commercialFeatureKeys, type CommercialEntitlements } from "@/modules/billing/commercial-catalog";
import type { CommercialUsage } from "@/modules/billing/commercial-access";
import { formatCurrency } from "@/lib/format";

export function CommercialUsagePanel({ initialUsage, initialEntitlements }: { initialUsage: CommercialUsage | null; initialEntitlements: CommercialEntitlements }) {
  const [usage, setUsage] = useState(initialUsage);
  const [entitlements, setEntitlements] = useState(initialEntitlements);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/tenant/plan", { cache: "no-store", signal: controller.signal }).then(async r => {
      if (!r.ok) throw Error();
      const data = await r.json();
      setUsage(data.usage); setEntitlements(data.entitlements);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, []);
  if (!usage) return <p className="surface-card rounded-xl p-5">Sin plan asignado.</p>;
  const limits = [
    { label: "Barberos activos", used: usage.barbers, max: usage.maxBarbers, display: String(usage.barbers), limit: usage.maxBarbers?.toString() },
    { label: "Recepcionistas activos", used: usage.receptionists, max: usage.maxReceptionists, display: String(usage.receptionists), limit: usage.maxReceptionists?.toString() },
    { label: "Sucursales activas", used: usage.branches, max: usage.maxBranches, display: String(usage.branches), limit: usage.maxBranches?.toString() },
    { label: "Almacenamiento de fotos", used: usage.photoBytes, max: usage.photoStorageGb === null ? null : usage.photoStorageGb * GB_BYTES, display: photoUsageLabel(usage.photoBytes), limit: usage.photoStorageGb === null ? undefined : usage.photoStorageGb + " GB" },
  ];
  return <section className="surface-card rounded-xl p-5 space-y-5">
    <div><p className="text-xs text-[#a19d94]">Mi suscripción</p><h2 className="text-2xl font-semibold">{usage.planName}</h2>
      {usage.priceCents !== null && usage.currency && <p className="text-[#d4b06a]">{formatCurrency(usage.priceCents, usage.currency)} / mes base</p>}
      {usage.effectivePriceCents !== null && usage.currency && <p className="text-sm">Importe del ciclo {usage.billingCycle === "ANNUAL" ? "anual" : usage.billingCycle === "SEMIANNUAL" ? "semestral" : "mensual"}: {formatCurrency(usage.effectivePriceCents, usage.currency)}</p>}
      <p className="text-sm text-[#a19d94]">{usage.subscriptionStatus ?? "Sin suscripción registrada"}{usage.periodEnd ? " · Fin del periodo: " + new Date(usage.periodEnd).toLocaleDateString("es-MX") : ""}</p></div>
    {error && <p role="status" className="text-amber-300 text-xs">No se pudo actualizar el consumo. Se muestran los últimos datos de la página.</p>}
    <div className="grid gap-3 sm:grid-cols-2">{limits.map(item => <div key={item.label} className="rounded-lg border border-white/10 p-4 space-y-2">
      <p className="text-xs text-[#a19d94]">{item.label}</p><p className="text-xl font-semibold">{item.display} <span className="text-sm text-[#a19d94]">/ {item.limit ?? "Sin límite configurado"}</span></p>
      {item.max !== null && <><div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden"><div className={item.used >= item.max ? "bg-amber-400 h-full" : "bg-[#c9a45c] h-full"} style={{ width: (item.max === 0 ? 100 : Math.min(100, item.used / item.max * 100)) + "%" }} /></div>{item.used >= item.max && <p className="text-xs text-amber-300">Límite alcanzado. No se eliminarán registros existentes.</p>}</>}
    </div>)}</div>
    <p className="text-xs text-[#a19d94]">La cuota cuenta las fotos subidas de perfiles de barberos y portafolio. Las imágenes alojadas en sitios externos no ocupan esta cuota.</p>
    <h3 className="font-semibold">Funciones de tu plan</h3>
    <ul className="grid sm:grid-cols-2 gap-2 text-sm">{commercialFeatureKeys.map(key => <li key={key} className="flex justify-between gap-2 rounded border border-white/10 p-2"><span>{commercialFeatures[key]}</span><span className={entitlements[key] ? "text-emerald-300" : "text-[#a19d94]"}>{entitlements[key] ? "Incluida" : "Bloqueada"}</span></li>)}</ul>
    <p className="text-sm text-[#a19d94]">Solicita un cambio de plan en Soporte Vorantheus. Las membresías y tarjetas emitidas anteriormente conservan su historial y canje válido.</p>
  </section>;
}
