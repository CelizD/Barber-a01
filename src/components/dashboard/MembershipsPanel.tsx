"use client";

import { useState } from "react";
import { Crown, Infinity as InfinityIcon, Plus, RefreshCw, TicketCheck } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import type { ClientMembershipItem, MembershipPlanItem } from "@/modules/memberships/service";

interface Props {
  allowNew?: boolean;
  currency: string;
  locale: string;
  clients: { id: string; fullName: string; phone: string }[];
  initialOverview: {
    plans: MembershipPlanItem[];
    memberships: ClientMembershipItem[];
    activeMembersCount: number;
    membershipMrrCents: number;
  };
}

export function MembershipsPanel({ currency, locale, clients, initialOverview, allowNew = true }: Props) {
  const [overview, setOverview] = useState(initialOverview);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Create plan form
  const [planName, setPlanName] = useState("");
  const [planDescription, setPlanDescription] = useState("");
  const [planPrice, setPlanPrice] = useState("1490");
  const [planUnlimited, setPlanUnlimited] = useState(false);
  const [planCredits, setPlanCredits] = useState("4");

  // Enroll client form
  const [enrollClientId, setEnrollClientId] = useState(clients[0]?.id ?? "");
  const [enrollPlanId, setEnrollPlanId] = useState(initialOverview.plans[0]?.id ?? "");
  const [enrollAutoRenew, setEnrollAutoRenew] = useState(true);

  async function refresh() {
    const res = await fetch("/api/memberships/subscriptions");
    if (res.ok) {
      const data = await res.json();
      setOverview(data);
    }
  }

  async function handleCreatePlan(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setError(null);
    const res = await fetch("/api/memberships/plans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: planName,
        description: planDescription,
        priceCents: Math.round(Number(planPrice || 0) * 100),
        isUnlimited: planUnlimited,
        includedCredits: planUnlimited ? null : Number(planCredits || 4),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "No se pudo crear el plan");
      return;
    }
    setPlanName("");
    setPlanDescription("");
    setFeedback(`Plan "${data.plan.name}" creado correctamente.`);
    await refresh();
  }

  async function handleEnroll(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setError(null);
    const res = await fetch("/api/memberships/subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: enrollClientId,
        planId: enrollPlanId,
        autoRenew: enrollAutoRenew,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "No se pudo inscribir al cliente");
      return;
    }
    setFeedback("Cliente inscrito al Club VIP correctamente.");
    await refresh();
  }

  async function handleConsume(membershipId: string, clientName: string) {
    setFeedback(null);
    setError(null);
    const res = await fetch(`/api/memberships/subscriptions/${membershipId}/consume`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notes: "Consumo registrado desde panel" }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? "No fue posible registrar el uso");
      return;
    }
    setFeedback(`Uso descontado para ${clientName}.`);
    await refresh();
  }

  async function handleToggleAutoRenew(m: ClientMembershipItem) {
    const res = await fetch("/api/memberships/subscriptions", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ membershipId: m.id, autoRenew: !m.autoRenew }),
    });
    if (res.ok) {
      setFeedback(
        `Renovación automática ${!m.autoRenew ? "activada" : "desactivada"} para ${m.clientName}.`,
      );
      await refresh();
    }
  }

  async function handleToggleStatus(m: ClientMembershipItem) {
    const nextStatus = m.status === "ACTIVE" ? "PAUSED" : "ACTIVE";
    const res = await fetch("/api/memberships/subscriptions", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ membershipId: m.id, status: nextStatus }),
    });
    if (res.ok) {
      setFeedback(`Membresía de ${m.clientName} actualizada a ${nextStatus}.`);
      await refresh();
    }
  }

  return (
    <div className="space-y-6">
      {/* KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="surface-card rounded-lg p-5">
          <p className="text-xs text-[#a19d94]">Miembros VIP Activos</p>
          <p className="font-serif text-3xl font-semibold text-[#c9a45c] mt-1">
            {overview.activeMembersCount}
          </p>
        </div>
        <div className="surface-card rounded-lg p-5">
          <p className="text-xs text-[#a19d94]">Ingreso Mensual Recurrente (Club VIP)</p>
          <p className="font-serif text-3xl font-semibold mt-1">
            {formatCurrency(overview.membershipMrrCents, currency, locale)}
          </p>
        </div>
        <div className="surface-card rounded-lg p-5">
          <p className="text-xs text-[#a19d94]">Planes Disponibles</p>
          <p className="font-serif text-3xl font-semibold mt-1">{overview.plans.length}</p>
        </div>
      </div>

      {feedback && (
        <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2 text-xs text-[#dfbe7a]">
          {feedback}
        </div>
      )}
      {error && (
        <div className="rounded-md border border-red-500/35 bg-red-500/10 px-4 py-2 text-xs text-red-300">
          {error}
        </div>
      )}

      {/* Active Members Table */}
      <section className="surface-card rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between">
          <h2 className="font-serif text-xl font-semibold flex items-center gap-2">
            <Crown className="h-5 w-5 text-[#c9a45c]" />
            Miembros Inscritos — Control de Usos y Renovación
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-[#a19d94] border-b border-white/[0.08]">
              <tr>
                <th className="py-3 px-4">Cliente</th>
                <th className="py-3 px-4">Plan VIP</th>
                <th className="py-3 px-4">Usos Restantes</th>
                <th className="py-3 px-4">Próximo Corte</th>
                <th className="py-3 px-4">Auto-Renovar</th>
                <th className="py-3 px-4">Estado</th>
                <th className="py-3 px-4">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {overview.memberships.map((m) => (
                <tr key={m.id}>
                  <td className="py-3 px-4">
                    <div className="font-medium text-[#f4f1ea]">{m.clientName}</div>
                    <div className="text-[#a19d94]">{m.clientPhone}</div>
                  </td>
                  <td className="py-3 px-4">
                    <div className="text-[#f4f1ea]">{m.planName}</div>
                    <div className="text-[#c9a45c]">
                      {formatCurrency(m.priceCents, currency, locale)}/mes
                    </div>
                  </td>
                  <td className="py-3 px-4 font-semibold">
                    {m.isUnlimited ? (
                      <span className="inline-flex items-center gap-1 text-[#dfbe7a]">
                        <InfinityIcon className="h-4 w-4" /> Ilimitado
                      </span>
                    ) : (
                      <span>
                        {m.creditsRemaining ?? 0} / {m.includedCredits ?? 0}
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-[#a19d94]">
                    {new Date(m.currentPeriodEnd).toLocaleDateString(locale)}
                  </td>
                  <td className="py-3 px-4">
                    <button
                      type="button"
                      disabled={!allowNew && !m.autoRenew}
                      onClick={() => handleToggleAutoRenew(m)}
                      className={`px-2 py-0.5 rounded border inline-flex items-center gap-1 ${
                        m.autoRenew
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                          : "border-white/10 text-[#a19d94]"
                      }`}
                    >
                      <RefreshCw className="h-3 w-3" />
                      {m.autoRenew ? "Sí" : "No"}
                    </button>
                  </td>
                  <td className="py-3 px-4">
                    <span className="px-2 py-0.5 rounded bg-white/[0.05] border border-white/10">
                      {m.status}
                    </span>
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={
                          m.status !== "ACTIVE" ||
                          (!m.isUnlimited && (m.creditsRemaining ?? 0) <= 0)
                        }
                        onClick={() => handleConsume(m.id, m.clientName)}
                        className="btn-gold px-2.5 py-1 rounded text-xs inline-flex items-center gap-1"
                      >
                        <TicketCheck className="h-3.5 w-3.5" />
                        Usar 1
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleStatus(m)}
                        className="btn-ghost px-2.5 py-1 rounded text-xs"
                      >
                        {m.status === "ACTIVE" ? "Pausar" : "Reactivar"}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {!allowNew && <p className="surface-card rounded-xl p-4 text-sm text-[#a19d94]">Creación de planes, nuevas inscripciones y renovaciones nuevas no habilitadas. Los créditos existentes pueden utilizarse hasta su vencimiento.</p>}
      {/* Forms: Enroll Client & Create Plan */}
      {allowNew && <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form onSubmit={handleEnroll} className="lg:col-span-6 surface-card rounded-xl p-6 space-y-3.5">
          <h3 className="font-serif text-xl font-semibold">Inscribir cliente al Club VIP</h3>
          <div>
            <label className="block text-xs text-[#a19d94] mb-1">Cliente</label>
            <select
              required
              value={enrollClientId}
              onChange={(e) => setEnrollClientId(e.target.value)}
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            >
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.fullName} ({c.phone})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-[#a19d94] mb-1">Plan mensual</label>
            <select
              required
              value={enrollPlanId}
              onChange={(e) => setEnrollPlanId(e.target.value)}
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            >
              {overview.plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {formatCurrency(p.priceCents, currency, locale)}/mes
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 text-xs text-[#a19d94]">
            <input
              type="checkbox"
              checked={enrollAutoRenew}
              onChange={(e) => setEnrollAutoRenew(e.target.checked)}
              className="accent-[#c9a45c]"
            />
            Activar renovación automática mensual
          </label>
          <button type="submit" className="btn-gold w-full py-2.5 rounded-md text-sm">
            Activar membresía VIP
          </button>
        </form>

        <form onSubmit={handleCreatePlan} className="lg:col-span-6 surface-card rounded-xl p-6 space-y-3.5">
          <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
            <Plus className="h-4 w-4 text-[#c9a45c]" />
            Crear nuevo plan mensual
          </h3>
          <input
            required
            value={planName}
            onChange={(e) => setPlanName(e.target.value)}
            placeholder="Ej. Club Ejecutivo — 4 Cortes al Mes"
            className="input-dark w-full rounded-md px-3 py-2 text-sm"
          />
          <input
            value={planDescription}
            onChange={(e) => setPlanDescription(e.target.value)}
            placeholder="Descripción breve de beneficios"
            className="input-dark w-full rounded-md px-3 py-2 text-xs"
          />
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Precio mensual ({currency})</label>
              <input
                type="number"
                min={0}
                required
                value={planPrice}
                onChange={(e) => setPlanPrice(e.target.value)}
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Usos incluidos / mes</label>
              <input
                type="number"
                min={1}
                disabled={planUnlimited}
                value={planCredits}
                onChange={(e) => setPlanCredits(e.target.value)}
                className="input-dark w-full rounded-md px-3 py-2 text-sm disabled:opacity-40"
              />
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs text-[#a19d94]">
            <input
              type="checkbox"
              checked={planUnlimited}
              onChange={(e) => setPlanUnlimited(e.target.checked)}
              className="accent-[#c9a45c]"
            />
            Plan ilimitado (ej. corte + barba ilimitado)
          </label>
          <button type="submit" className="btn-ghost w-full py-2.5 rounded-md text-xs font-semibold">
            Guardar plan VIP
          </button>
        </form>
      </div>}
    </div>
  );
}
