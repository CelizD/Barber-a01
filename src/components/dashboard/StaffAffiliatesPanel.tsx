"use client";

import { useEffect, useState } from "react";
import { Copy, Handshake } from "lucide-react";
import { formatCurrency } from "@/lib/format";

interface AffiliateRow {
  id: string;
  name: string;
  email: string;
  referralCode: string;
  commissionPercent: number;
  isActive: boolean;
  referralsCount: number;
  totalCommissionCents: number;
  pendingCommissionCents: number;
}

interface ReferralRow {
  id: string;
  affiliateName: string;
  referralCode: string;
  tenantName: string;
  subscriptionAmountCents: number;
  commissionCents: number;
  status: "PENDING" | "APPROVED" | "PAID";
  createdAt: string;
}

export function StaffAffiliatesPanel({
  currency = "MXN",
  locale = "es-MX",
}: {
  currency?: string;
  locale?: string;
}) {
  const [affiliates, setAffiliates] = useState<AffiliateRow[]>([]);
  const [referrals, setReferrals] = useState<ReferralRow[]>([]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [commissionPercent, setCommissionPercent] = useState(20);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function load() {
    const res = await fetch("/api/admin/affiliates");
    if (res.ok) {
      const d = await res.json();
      setAffiliates(d.affiliates ?? []);
      setReferrals(d.referrals ?? []);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch("/api/admin/affiliates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email, commissionPercent }),
    });
    const d = await res.json();
    if (!res.ok) {
      setFeedback(d.error ?? "No se pudo registrar el afiliado.");
      return;
    }
    setName("");
    setEmail("");
    setFeedback(`Afiliado creado con código ${d.affiliate.referralCode}.`);
    await load();
  }

  async function handleReferralStatus(referralId: string, status: "APPROVED" | "PAID") {
    await fetch("/api/admin/affiliates", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "referral_status", referralId, status }),
    });
    await load();
  }

  return (
    <div className="space-y-8">
      <div className="pb-4 border-b border-white/[0.1]">
        <h2 className="text-xl font-semibold tracking-[-0.025em] flex items-center gap-2">
          <Handshake className="h-5 w-5 text-[#d4b06a]" />
          Referidos y Programa de Afiliados
        </h2>
        <p className="text-xs text-[#86868b] mt-1">
          Crea socios con enlace directo a <span className="font-mono">/registro?ref=CODIGO</span> y
          administra comisiones por cada barbería referida.
        </p>
      </div>

      {feedback && (
        <div className="border-y border-[#d4b06a]/30 bg-[#d4b06a]/[0.07] px-4 py-2.5 text-xs text-[#e6c88a]">
          {feedback}
        </div>
      )}

      <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-4 gap-3 pb-6 border-b border-white/[0.1]">
        <input
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Nombre del socio / afiliado"
          className="input-dark rounded-xl px-3.5 py-2.5 text-sm"
        />
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="socio@correo.com"
          className="input-dark rounded-xl px-3.5 py-2.5 text-sm"
        />
        <input
          type="number"
          min={1}
          max={60}
          value={commissionPercent}
          onChange={(e) => setCommissionPercent(Number(e.target.value))}
          title="% de comisión"
          className="input-dark rounded-xl px-3.5 py-2.5 text-sm"
        />
        <button type="submit" className="btn-apple-white rounded-full text-xs py-2.5">
          Registrar afiliado ({commissionPercent}%)
        </button>
      </form>

      {/* Affiliates List */}
      <div className="space-y-2">
        <p className="text-xs font-medium text-[#86868b]">Socios activos</p>
        <div className="border-y border-white/[0.1] divide-y divide-white/[0.08] text-xs">
          {affiliates.length === 0 ? (
            <p className="py-6 text-[#86868b]">Aún no hay afiliados registrados.</p>
          ) : (
            affiliates.map((a) => {
              const link = `https://barberia.vorantheus.com/registro?ref=${a.referralCode}`;
              return (
                <div
                  key={a.id}
                  className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div>
                    <p className="font-semibold text-[#f5f5f7]">
                      {a.name}{" "}
                      <span className="font-mono text-[#d4b06a] ml-1.5">{a.referralCode}</span>
                    </p>
                    <p className="text-[11px] text-[#86868b] mt-0.5 tabular-nums">
                      {a.email} · {a.commissionPercent}% comisión · {a.referralsCount} referidos ·
                      Pendiente: {formatCurrency(a.pendingCommissionCents, currency, locale)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigator.clipboard?.writeText(link)}
                    className="btn-ghost px-3 py-1.5 rounded-full text-[11px] flex items-center gap-1 self-start sm:self-center"
                  >
                    <Copy className="h-3 w-3" />
                    Copiar enlace ?ref=
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Referrals Commission Ledger */}
      <div className="space-y-2">
        <p className="text-xs font-medium text-[#86868b]">Comisiones por referidos</p>
        <div className="border-y border-white/[0.1] divide-y divide-white/[0.08] text-xs">
          {referrals.length === 0 ? (
            <p className="py-6 text-[#86868b]">Sin contrataciones referidas aún.</p>
          ) : (
            referrals.map((r) => (
              <div
                key={r.id}
                className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div>
                  <p className="font-medium text-[#f5f5f7]">
                    {r.tenantName} <span className="text-[#86868b]">vía {r.affiliateName}</span>
                  </p>
                  <p className="text-[11px] text-[#86868b] tabular-nums">
                    Comisión: {formatCurrency(r.commissionCents, currency, locale)} · Estado:{" "}
                    <span className="text-[#d4b06a]">{r.status}</span>
                  </p>
                </div>
                {r.status !== "PAID" && (
                  <div className="flex gap-2">
                    {r.status === "PENDING" && (
                      <button
                        type="button"
                        onClick={() => handleReferralStatus(r.id, "APPROVED")}
                        className="btn-ghost px-3 py-1 rounded-full text-[11px]"
                      >
                        Aprobar
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleReferralStatus(r.id, "PAID")}
                      className="btn-gold px-3 py-1 rounded-full text-[11px]"
                    >
                      Marcar pagada
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
