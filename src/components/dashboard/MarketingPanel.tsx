"use client";

import { useState } from "react";
import { Gift, Megaphone, Percent, Send } from "lucide-react";
import type { ClientLoyaltyBalance, OffPeakPromoShape } from "@/modules/marketing/service";

interface RewardRow {
  id: string;
  name: string;
  description: string | null;
  pointsRequired: number;
  discountPercent: number;
}

interface CampaignRow {
  id: string;
  name: string;
  type: string;
  channel: string;
  messageBody: string;
  recipientsCount: number;
  status: string;
  sentAt: string;
}

interface Props {
  locale: string;
  initialOverview: {
    rewards: RewardRow[];
    balances: ClientLoyaltyBalance[];
    promos: OffPeakPromoShape[];
    campaigns: CampaignRow[];
    inactiveClientsCount: number;
  };
}

const DAY_LABELS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

export function MarketingPanel({ locale, initialOverview }: Props) {
  const [overview, setOverview] = useState(initialOverview);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Off-peak promo form
  const [promoName, setPromoName] = useState("");
  const [promoCode, setPromoCode] = useState("");
  const [promoDiscount, setPromoDiscount] = useState(15);
  const [promoStart, setPromoStart] = useState("10:00");
  const [promoEnd, setPromoEnd] = useState("14:00");

  // Campaign form
  const [campName, setCampName] = useState("");
  const [campType, setCampType] = useState<"REACTIVATION" | "OFF_PEAK" | "LOYALTY_BLAST">(
    "REACTIVATION",
  );
  const [campChannel, setCampChannel] = useState<"BOTH" | "WHATSAPP" | "EMAIL">("BOTH");
  const [campMessage, setCampMessage] = useState(
    "Te extrañamos en Vorantheus Grooming Club. Reserva esta semana con 15% OFF usando VALLE15.",
  );

  async function refresh() {
    const res = await fetch("/api/marketing/overview");
    if (res.ok) {
      const data = await res.json();
      setOverview(data);
    }
  }

  async function handleAwardPoints(clientId: string, points: number) {
    setFeedback(null);
    const res = await fetch("/api/marketing/loyalty", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "award",
        clientId,
        points,
        reason: "Bono de fidelización Vorantheus",
      }),
    });
    if (res.ok) {
      setFeedback(`+${points} puntos otorgados.`);
      await refresh();
    }
  }

  async function handleRedeem(clientId: string, rewardId: string) {
    setFeedback(null);
    const res = await fetch("/api/marketing/loyalty", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "redeem", clientId, rewardId }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFeedback(data.error ?? "No fue posible canjear la recompensa");
      return;
    }
    setFeedback(`Recompensa canjeada. Saldo restante: ${data.remainingBalance} pts.`);
    await refresh();
  }

  async function handleCreatePromo(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch("/api/marketing/promotions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: promoName,
        code: promoCode,
        discountPercent: Number(promoDiscount),
        daysOfWeek: [1, 2, 3],
        startTime: promoStart,
        endTime: promoEnd,
      }),
    });
    if (res.ok) {
      setPromoName("");
      setPromoCode("");
      setFeedback("Promoción de horas valle creada.");
      await refresh();
    }
  }

  async function handleSendCampaign(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch("/api/marketing/campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: campName,
        type: campType,
        channel: campChannel,
        messageBody: campMessage,
        inactiveDays: 21,
      }),
    });
    const data = await res.json();
    if (res.ok) {
      setCampName("");
      setFeedback(
        `Campaña "${data.campaign.name}" enviada a ${data.campaign.recipientsCount} destinatarios (modo sandbox).`,
      );
      await refresh();
    }
  }

  return (
    <div className="space-y-8">
      {feedback && (
        <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2.5 text-xs text-[#dfbe7a]">
          {feedback}
        </div>
      )}

      {/* Loyalty Points & Rewards */}
      <section className="surface-card rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-serif text-2xl font-semibold flex items-center gap-2">
              <Gift className="h-5 w-5 text-[#c9a45c]" />
              Programa de Puntos y Recompensas
            </h2>
            <p className="text-xs text-[#a19d94]">
              Otorga puntos a clientes frecuentes y canjea beneficios directamente desde el panel.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {overview.rewards.map((r) => (
              <span
                key={r.id}
                className="text-xs px-3 py-1.5 rounded-md bg-white/[0.04] border border-white/10"
              >
                <strong className="text-[#c9a45c]">{r.pointsRequired} pts</strong> · {r.name}
              </span>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-[#a19d94] border-b border-white/[0.08]">
              <tr>
                <th className="py-2.5 px-3">Cliente</th>
                <th className="py-2.5 px-3">Visitas</th>
                <th className="py-2.5 px-3">Puntos</th>
                <th className="py-2.5 px-3">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {overview.balances.map((b) => (
                <tr key={b.clientId}>
                  <td className="py-3 px-3">
                    <div className="font-medium text-[#f4f1ea]">{b.fullName}</div>
                    <div className="text-xs text-[#a19d94]">{b.phone}</div>
                  </td>
                  <td className="py-3 px-3">{b.visitsCount}</td>
                  <td className="py-3 px-3 font-semibold text-[#c9a45c]">{b.pointsBalance} pts</td>
                  <td className="py-3 px-3">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => handleAwardPoints(b.clientId, 50)}
                        className="btn-ghost px-2.5 py-1 rounded text-xs"
                      >
                        +50 pts
                      </button>
                      {overview.rewards.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          disabled={b.pointsBalance < r.pointsRequired}
                          onClick={() => handleRedeem(b.clientId, r.id)}
                          className="btn-gold px-2.5 py-1 rounded text-xs"
                        >
                          Canjear ({r.pointsRequired})
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Off-peak promos + Campaigns */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-6 surface-card rounded-xl p-6 space-y-4">
          <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
            <Percent className="h-5 w-5 text-[#c9a45c]" />
            Promociones para Horas Valle
          </h3>

          <div className="space-y-2.5">
            {overview.promos.map((p) => (
              <div
                key={p.id}
                className="rounded-lg border border-white/[0.08] bg-[#0d0d11] p-3.5 flex items-center justify-between gap-3"
              >
                <div>
                  <p className="text-sm font-medium text-[#f4f1ea]">
                    {p.name}{" "}
                    <span className="text-xs font-mono text-[#c9a45c] ml-1.5">{p.code}</span>
                  </p>
                  <p className="text-xs text-[#a19d94] mt-0.5">
                    {p.daysOfWeekJson.map((d) => DAY_LABELS[d]).join(", ")} · {p.startTime}–{p.endTime}
                  </p>
                </div>
                <span className="text-sm font-semibold text-[#dfbe7a]">-{p.discountPercent}%</span>
              </div>
            ))}
          </div>

          <form onSubmit={handleCreatePromo} className="pt-3 border-t border-white/[0.08] space-y-3">
            <div className="grid grid-cols-2 gap-2.5">
              <input
                required
                value={promoName}
                onChange={(e) => setPromoName(e.target.value)}
                placeholder="Nombre promoción"
                className="input-dark rounded-md px-3 py-2 text-xs"
              />
              <input
                required
                value={promoCode}
                onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                placeholder="Código (ej. TARDE15)"
                className="input-dark rounded-md px-3 py-2 text-xs"
              />
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <input
                type="number"
                min={5}
                max={90}
                value={promoDiscount}
                onChange={(e) => setPromoDiscount(Number(e.target.value))}
                className="input-dark rounded-md px-3 py-2 text-xs"
              />
              <input
                type="time"
                value={promoStart}
                onChange={(e) => setPromoStart(e.target.value)}
                className="input-dark rounded-md px-3 py-2 text-xs"
              />
              <input
                type="time"
                value={promoEnd}
                onChange={(e) => setPromoEnd(e.target.value)}
                className="input-dark rounded-md px-3 py-2 text-xs"
              />
            </div>
            <button type="submit" className="btn-ghost w-full py-2 rounded-md text-xs font-medium">
              Crear promoción horas valle
            </button>
          </form>
        </section>

        <section className="lg:col-span-6 surface-card rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
              <Megaphone className="h-5 w-5 text-[#c9a45c]" />
              Campañas y Reactivación
            </h3>
            <span className="text-xs text-[#a19d94]">
              {overview.inactiveClientsCount} inactivos (&gt;21 días)
            </span>
          </div>

          <form onSubmit={handleSendCampaign} className="space-y-3">
            <input
              required
              value={campName}
              onChange={(e) => setCampName(e.target.value)}
              placeholder="Nombre de campaña (ej. Reactivación Diciembre)"
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
            <div className="grid grid-cols-2 gap-2.5">
              <select
                value={campType}
                onChange={(e) =>
                  setCampType(e.target.value as "REACTIVATION" | "OFF_PEAK" | "LOYALTY_BLAST")
                }
                className="input-dark rounded-md px-3 py-2 text-xs"
              >
                <option value="REACTIVATION">Reactivación automática</option>
                <option value="OFF_PEAK">Promoción horas valle</option>
                <option value="LOYALTY_BLAST">Aviso de puntos / club</option>
              </select>
              <select
                value={campChannel}
                onChange={(e) => setCampChannel(e.target.value as "BOTH" | "WHATSAPP" | "EMAIL")}
                className="input-dark rounded-md px-3 py-2 text-xs"
              >
                <option value="BOTH">WhatsApp + Email</option>
                <option value="WHATSAPP">Solo WhatsApp</option>
                <option value="EMAIL">Solo Email</option>
              </select>
            </div>
            <textarea
              required
              rows={2}
              value={campMessage}
              onChange={(e) => setCampMessage(e.target.value)}
              className="input-dark w-full rounded-md px-3 py-2 text-xs"
            />
            <button
              type="submit"
              className="btn-gold w-full py-2.5 rounded-md text-xs flex items-center justify-center gap-1.5"
            >
              <Send className="h-3.5 w-3.5" />
              Enviar campaña
            </button>
          </form>

          <div className="pt-3 border-t border-white/[0.08] space-y-2">
            <p className="text-xs text-[#a19d94] font-medium">Historial de campañas</p>
            {overview.campaigns.map((c) => (
              <div
                key={c.id}
                className="rounded-md bg-[#0d0d11] border border-white/[0.06] px-3 py-2 flex items-center justify-between text-xs"
              >
                <div>
                  <p className="font-medium text-[#f4f1ea]">{c.name}</p>
                  <p className="text-[11px] text-[#a19d94]">
                    {c.type} · {c.channel} · {new Date(c.sentAt).toLocaleDateString(locale)}
                  </p>
                </div>
                <span className="text-[#c9a45c] font-semibold">{c.recipientsCount} envíos</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
