"use client";

import type { CommercialUsage } from "@/modules/billing/commercial-access";
import { photoUsageLabel } from "@/modules/billing/commercial-catalog";
import { useEffect, useState } from "react";
import { CalendarPlus, LogOut, X } from "lucide-react";
import { formatCurrency } from "@/lib/format";

interface TenantOverviewData {
  tenant: {
    id: string;
    slug: string;
    name: string;
    status: string;
    phone: string | null;
    address: string | null;
    currency: string;
    locale: string;
    createdAt: string;
  };
  counts: {
    users: number;
    branches: number;
    barbers: number;
    services: number;
    recentAppointments: number;
  };
  owner: {
    id: string;
    fullName: string;
    email: string;
    lastLoginAt: string | null;
  } | null;
  commercialUsage?: CommercialUsage | null;
  subscription: {
    status: string;
    billingCycle: string;
    planName: string;
    trialEndsAt: string | null;
    effectivePriceCents: number;
    currentPeriodEnd: string;
  } | null;
  recentLogs: { id: string; action: string; entityType: string; createdAt: string }[];
}

export function StaffTenant360Modal({
  tenantId,
  onClose,
}: {
  tenantId: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<TenantOverviewData | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const res = await fetch(`/api/admin/tenants/${tenantId}/overview`);
    if (res.ok) {
      setData(await res.json());
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId]);

  async function runAction(payload: { action: "extend_trial"; days: number } | { action: "force_logout_tenant" }) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/overview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const out = await res.json();
      if (res.ok) {
        setMessage(
          payload.action === "extend_trial"
            ? `Se otorgaron +${payload.days} días adicionales.`
            : `Sesiones cerradas forzosamente: ${out.totalRevoked ?? 0}.`,
        );
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex justify-end"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl h-full bg-[#09090b] border-l border-white/[0.1] overflow-y-auto p-6 space-y-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-4 border-b border-white/[0.1]">
          <div>
            <p className="text-[11px] uppercase tracking-[0.18em] text-[#d4b06a]">
              Vista 360° de Barbería
            </p>
            <h2 className="text-xl font-semibold mt-1">{data?.tenant.name ?? "Cargando..."}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 rounded-full border border-white/15 flex items-center justify-center text-[#86868b] hover:text-[#f5f5f7]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {message && (
          <div className="border-y border-emerald-500/30 bg-emerald-500/[0.07] px-3.5 py-2.5 text-xs text-emerald-300">
            {message}
          </div>
        )}

        {data && (
          <>
            {/* Quick Staff Actions */}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => runAction({ action: "extend_trial", days: 7 })}
                className="btn-ghost px-3 py-1.5 rounded-full text-xs flex items-center gap-1.5"
              >
                <CalendarPlus className="h-3.5 w-3.5 text-[#d4b06a]" />
                +7 días prueba
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => runAction({ action: "extend_trial", days: 30 })}
                className="btn-ghost px-3 py-1.5 rounded-full text-xs flex items-center gap-1.5"
              >
                <CalendarPlus className="h-3.5 w-3.5 text-[#d4b06a]" />
                +30 días cortesía
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => runAction({ action: "force_logout_tenant" })}
                className="btn-ghost px-3 py-1.5 rounded-full text-xs text-red-300 border-red-500/30 flex items-center gap-1.5"
              >
                <LogOut className="h-3.5 w-3.5" />
                Forzar cierre de sesiones
              </button>
            </div>

            {/* Counts Strip */}
            <div className="grid grid-cols-4 border-y border-white/[0.1] divide-x divide-white/[0.1] text-center text-xs">
              <div className="py-3">
                <p className="text-[#86868b]">Sucursales</p>
                <p className="text-lg font-semibold mt-0.5 tabular-nums">{data.counts.branches}</p>
              </div>
              <div className="py-3">
                <p className="text-[#86868b]">Barberos</p>
                <p className="text-lg font-semibold mt-0.5 tabular-nums">{data.counts.barbers}</p>
              </div>
              <div className="py-3">
                <p className="text-[#86868b]">Servicios</p>
                <p className="text-lg font-semibold mt-0.5 tabular-nums">{data.counts.services}</p>
              </div>
              <div className="py-3">
                <p className="text-[#86868b]">Usuarios</p>
                <p className="text-lg font-semibold mt-0.5 tabular-nums">{data.counts.users}</p>
              </div>
            </div>

            {/* Owner & Subscription */}
            <div className="divide-y divide-white/[0.08] border-b border-white/[0.1] text-xs">
              <div className="py-3 flex justify-between">
                <span className="text-[#86868b]">Propietario</span>
                <span className="text-[#f5f5f7]">
                  {data.owner ? `${data.owner.fullName} (${data.owner.email})` : "Sin dueño"}
                </span>
              </div>
              <div className="py-3 flex justify-between">
                <span className="text-[#86868b]">Plan y ciclo</span>
                <span className="text-[#d4b06a] font-medium">
                  {data.subscription
                    ? `${data.subscription.planName} · ${data.subscription.billingCycle} (${data.subscription.status})`
                    : "Sin suscripción"}
                </span>
              </div>
              {data.commercialUsage && <div className="py-3 text-xs space-y-1"><p className="font-medium">Uso y límites del plan</p><p>Barberos {data.commercialUsage.barbers}/{data.commercialUsage.maxBarbers ?? "—"} · Recepción {data.commercialUsage.receptionists}/{data.commercialUsage.maxReceptionists ?? "—"}</p><p>Sucursales {data.commercialUsage.branches}/{data.commercialUsage.maxBranches ?? "—"} · Fotos {photoUsageLabel(data.commercialUsage.photoBytes)} / {data.commercialUsage.photoStorageGb ?? "—"} GB</p></div>}
              {data.subscription && (
                <div className="py-3 flex justify-between">
                  <span className="text-[#86868b]">Vence / Fin prueba</span>
                  <span className="text-[#f5f5f7] tabular-nums">
                    {new Date(
                      data.subscription.trialEndsAt ?? data.subscription.currentPeriodEnd,
                    ).toLocaleDateString(data.tenant.locale)}{" "}
                    ·{" "}
                    {formatCurrency(
                      data.subscription.effectivePriceCents,
                      data.tenant.currency,
                      data.tenant.locale,
                    )}
                  </span>
                </div>
              )}
            </div>

            {/* Recent Audit Activity */}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-[#86868b]">Actividad reciente</p>
              <div className="border-y border-white/[0.1] divide-y divide-white/[0.06] text-xs">
                {data.recentLogs.length === 0 ? (
                  <p className="py-4 text-[#86868b]">Sin actividad registrada.</p>
                ) : (
                  data.recentLogs.slice(0, 8).map((l) => (
                    <div key={l.id} className="py-2.5 flex justify-between gap-2">
                      <span className="font-mono text-[11px] text-[#f5f5f7]">{l.action}</span>
                      <span className="text-[11px] text-[#86868b]">
                        {new Date(l.createdAt).toLocaleString(data.tenant.locale)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
