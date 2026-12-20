"use client";

import { useEffect, useState } from "react";

interface PlanFlagsRow {
  id: string;
  code: string;
  name: string;
  priceCents: number;
  maxBranches: number;
  maxBarbers: number;
  featureFlags: Record<string, boolean>;
}

const CATALOG_FLAGS = [
  { key: "bookings_24_7", label: "Gestión de citas 24/7" },
  { key: "multi_branch", label: "Sucursales múltiples" },
  { key: "pos_inventory", label: "Caja POS e Inventario" },
  { key: "advanced_reports", label: "Reportes avanzados" },
  { key: "marketing_crm", label: "CRM, Puntos y Campañas" },
  { key: "cfdi_receipts", label: "Recibos y CFDI 4.0" },
  { key: "enterprise_api", label: "API Empresarial" },
];

export function StaffFeatureFlagsPanel() {
  const [plans, setPlans] = useState<PlanFlagsRow[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/admin/feature-flags")
      .then((r) => r.json())
      .then((d) => setPlans(d.plans ?? []))
      .catch(() => {});
  }, []);

  async function toggleFlag(plan: PlanFlagsRow, key: string) {
    const nextFlags = {
      ...plan.featureFlags,
      [key]: !plan.featureFlags[key],
    };
    setPlans((prev) =>
      prev.map((p) => (p.id === plan.id ? { ...p, featureFlags: nextFlags } : p)),
    );
    const res = await fetch("/api/admin/feature-flags", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ planId: plan.id, featureFlags: nextFlags }),
    });
    if (res.ok) {
      setMessage(`Feature Flag "${key}" actualizado para el plan ${plan.name}.`);
    }
  }

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-white/[0.1]">
        <h2 className="text-xl font-semibold tracking-[-0.025em]">
          Feature Flags por Plan (Sin tocar código)
        </h2>
        <p className="text-xs text-[#86868b] mt-1">
          Activa o desactiva módulos en Starter, Pro y Enterprise en tiempo real.
        </p>
      </div>

      {message && (
        <div className="border-y border-[#d4b06a]/30 bg-[#d4b06a]/[0.07] px-4 py-2.5 text-xs text-[#e6c88a]">
          {message}
        </div>
      )}

      <div className="overflow-x-auto border-y border-white/[0.1]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/[0.1] text-[#86868b]">
            <tr>
              <th className="py-3.5 pr-4 font-medium">Funcionalidad</th>
              {plans.map((p) => (
                <th key={p.id} className="py-3.5 px-4 font-semibold text-[#f5f5f7] text-center">
                  {p.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.08]">
            {CATALOG_FLAGS.map((flag) => (
              <tr key={flag.key} className="hover:bg-white/[0.02]">
                <td className="py-3.5 pr-4 font-medium text-[#f5f5f7]">{flag.label}</td>
                {plans.map((p) => {
                  const enabled = Boolean(p.featureFlags[flag.key]);
                  return (
                    <td key={p.id} className="py-3.5 px-4 text-center">
                      <button
                        type="button"
                        onClick={() => toggleFlag(p, flag.key)}
                        className={`px-3 py-1 rounded-full text-[11px] font-medium transition-colors ${
                          enabled
                            ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                            : "bg-white/[0.04] text-[#86868b] border border-white/[0.08]"
                        }`}
                      >
                        {enabled ? "Activo" : "—"}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
