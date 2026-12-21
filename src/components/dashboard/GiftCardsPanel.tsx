"use client";

import { useState } from "react";
import { Check, Copy, Gift, Layers, Plus, Sparkles, Ticket } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import type {
  GiftCardItem,
  GiftCardRedemptionItem,
  PackagePlanItem,
} from "@/modules/giftcards/service";

interface ServiceOption {
  id: string;
  name: string;
  priceCents: number;
}

interface Props {
  allowNew?: boolean;
  currency: string;
  locale: string;
  services: ServiceOption[];
  initialOverview: {
    plans: PackagePlanItem[];
    cards: GiftCardItem[];
    recentRedemptions: GiftCardRedemptionItem[];
  };
}

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Activo",
  DEPLETED: "Agotado",
  EXPIRED: "Expirado",
  CANCELLED: "Cancelado",
};

const CHANNEL_LABELS: Record<string, string> = {
  POS: "Caja POS",
  BOOKING: "Reserva Online",
  MANUAL: "Manual",
};

export function GiftCardsPanel({ currency, locale, services, initialOverview, allowNew = true }: Props) {
  const [plans, setPlans] = useState<PackagePlanItem[]>(initialOverview.plans);
  const [cards, setCards] = useState<GiftCardItem[]>(initialOverview.cards);
  const [redemptions, setRedemptions] = useState<GiftCardRedemptionItem[]>(
    initialOverview.recentRedemptions,
  );
  const [feedback, setFeedback] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // Issue card/package form
  const [issueType, setIssueType] = useState<"GIFT_CARD" | "PREPAID_PACKAGE">("GIFT_CARD");
  const [selectedPlanId, setSelectedPlanId] = useState<string>("");
  const [customCredits, setCustomCredits] = useState<string>("5");
  const [customServiceId, setCustomServiceId] = useState<string>("");
  const [amount, setAmount] = useState<string>("500");
  const [title, setTitle] = useState<string>("");
  const [purchaserName, setPurchaserName] = useState<string>("");
  const [recipientName, setRecipientName] = useState<string>("");
  const [recipientEmail, setRecipientEmail] = useState<string>("");
  const [recipientPhone, setRecipientPhone] = useState<string>("");
  const [validityDays, setValidityDays] = useState<string>("180");
  const [issuing, setIssuing] = useState(false);

  // New package plan form
  const [planName, setPlanName] = useState<string>("");
  const [planCredits, setPlanCredits] = useState<string>("5");
  const [planPrice, setPlanPrice] = useState<string>("1200");
  const [planServiceId, setPlanServiceId] = useState<string>("");
  const [planValidityDays, setPlanValidityDays] = useState<string>("180");
  const [creatingPlan, setCreatingPlan] = useState(false);

  const activeCards = cards.filter((c) => c.status === "ACTIVE");
  const totalActiveBalanceCents = activeCards
    .filter((c) => c.type === "GIFT_CARD")
    .reduce((sum, c) => sum + c.remainingBalanceCents, 0);
  const totalActiveCredits = activeCards
    .filter((c) => c.type === "PREPAID_PACKAGE")
    .reduce((sum, c) => sum + c.remainingCredits, 0);

  async function handleCopyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(null), 2000);
    } catch {
      setFeedback(`Código: ${code}`);
    }
  }

  async function handleIssue(e: React.FormEvent) {
    e.preventDefault();
    setIssuing(true);
    setFeedback(null);
    try {
      const payload =
        issueType === "GIFT_CARD"
          ? {
              type: "GIFT_CARD",
              title: title.trim() || `Tarjeta de Regalo ${formatCurrency(Math.round(Number(amount || 0) * 100), currency, locale)}`,
              amountCents: Math.round(Number(amount || 0) * 100),
              validityDays: Number(validityDays || 180),
              purchaserName,
              recipientName,
              recipientEmail,
              recipientPhone,
            }
          : {
              type: "PREPAID_PACKAGE",
              packagePlanId: selectedPlanId || null,
              serviceId: selectedPlanId ? null : customServiceId || null,
              totalCredits: selectedPlanId ? undefined : Number(customCredits || 5),
              title: title.trim() || undefined,
              validityDays: Number(validityDays || 180),
              purchaserName,
              recipientName,
              recipientEmail,
              recipientPhone,
            };

      const res = await fetch("/api/giftcards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error ?? "No se pudo emitir el código");
        return;
      }

      setPlans(data.overview.plans);
      setCards(data.overview.cards);
      setRedemptions(data.overview.recentRedemptions);
      setTitle("");
      setPurchaserName("");
      setRecipientName("");
      setRecipientEmail("");
      setRecipientPhone("");
      setFeedback(`Código emitido: ${data.card.code} — listo para canjear en Caja POS o al reservar.`);
    } finally {
      setIssuing(false);
    }
  }

  async function handleCreatePlan(e: React.FormEvent) {
    e.preventDefault();
    setCreatingPlan(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/giftcards/plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: planName,
          totalCredits: Number(planCredits || 5),
          priceCents: Math.round(Number(planPrice || 0) * 100),
          serviceId: planServiceId || null,
          validityDays: Number(planValidityDays || 180),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error ?? "No se pudo crear el paquete");
        return;
      }
      setPlans(data.overview.plans);
      setPlanName("");
      setFeedback(`Plantilla "${data.plan.name}" creada.`);
    } finally {
      setCreatingPlan(false);
    }
  }

  async function handleTogglePlan(planId: string, isActive: boolean) {
    const res = await fetch("/api/giftcards/plans", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ planId, isActive }),
    });
    if (res.ok) {
      const data = await res.json();
      setPlans(data.overview.plans);
    }
  }

  async function handleToggleCardStatus(cardId: string, status: "ACTIVE" | "CANCELLED") {
    const res = await fetch("/api/giftcards", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cardId, status }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFeedback(data.error ?? "No se pudo actualizar el estado");
      return;
    }
    setCards(data.overview.cards);
  }

  return (
    <div className="space-y-6">
      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="surface-card rounded-lg p-4">
          <p className="text-xs text-[#a19d94]">Códigos activos</p>
          <p className="font-serif text-2xl font-semibold text-[#c9a45c] mt-1">
            {activeCards.length}
          </p>
        </div>
        <div className="surface-card rounded-lg p-4">
          <p className="text-xs text-[#a19d94]">Saldo Gift Cards vigente</p>
          <p className="font-serif text-2xl font-semibold mt-1">
            {formatCurrency(totalActiveBalanceCents, currency, locale)}
          </p>
        </div>
        <div className="surface-card rounded-lg p-4">
          <p className="text-xs text-[#a19d94]">Usos en paquetes activos</p>
          <p className="font-serif text-2xl font-semibold text-[#dfbe7a] mt-1">
            {totalActiveCredits}
          </p>
        </div>
        <div className="surface-card rounded-lg p-4">
          <p className="text-xs text-[#a19d94]">Canjes registrados</p>
          <p className="font-serif text-2xl font-semibold mt-1">{redemptions.length}</p>
        </div>
      </div>

      {feedback && (
        <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2.5 text-xs text-[#dfbe7a]">
          {feedback}
        </div>
      )}

      {!allowNew && <p className="surface-card rounded-xl p-4 text-sm text-[#a19d94]">Emisión de nuevas tarjetas y paquetes no habilitada. Los códigos existentes conservan su validez y se pueden consultar o canjear.</p>}
      {/* Forms Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Issue Gift Card / Prepaid Package */}
        {allowNew && <form onSubmit={handleIssue} className="lg:col-span-7 surface-card rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-serif text-2xl font-semibold flex items-center gap-2">
              <Gift className="h-5 w-5 text-[#c9a45c]" />
              Emitir Gift Card o Paquete Prepagado
            </h2>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => setIssueType("GIFT_CARD")}
                className={`px-3 py-1.5 rounded-md text-xs font-medium ${
                  issueType === "GIFT_CARD" ? "btn-gold" : "btn-ghost text-[#a19d94]"
                }`}
              >
                Gift Card ($)
              </button>
              <button
                type="button"
                onClick={() => setIssueType("PREPAID_PACKAGE")}
                className={`px-3 py-1.5 rounded-md text-xs font-medium ${
                  issueType === "PREPAID_PACKAGE" ? "btn-gold" : "btn-ghost text-[#a19d94]"
                }`}
              >
                Paquete (Usos)
              </button>
            </div>
          </div>

          {issueType === "GIFT_CARD" ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs text-[#a19d94] mb-1">
                  Monto de la tarjeta ({currency}) *
                </label>
                <input
                  type="number"
                  min={1}
                  required
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="input-dark w-full rounded-md px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[#a19d94] mb-1">Vigencia (días)</label>
                <input
                  type="number"
                  min={7}
                  max={730}
                  value={validityDays}
                  onChange={(e) => setValidityDays(e.target.value)}
                  className="input-dark w-full rounded-md px-3 py-2 text-sm"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3.5">
              <div>
                <label className="block text-xs text-[#a19d94] mb-1">
                  Plantilla de paquete (opcional)
                </label>
                <select
                  value={selectedPlanId}
                  onChange={(e) => setSelectedPlanId(e.target.value)}
                  className="input-dark w-full rounded-md px-3 py-2 text-sm"
                >
                  <option value="">— Paquete personalizado —</option>
                  {plans
                    .filter((p) => p.isActive)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {p.totalCredits} usos (
                        {formatCurrency(p.priceCents, currency, locale)})
                      </option>
                    ))}
                </select>
              </div>
              {!selectedPlanId && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs text-[#a19d94] mb-1">Número de usos *</label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      required
                      value={customCredits}
                      onChange={(e) => setCustomCredits(e.target.value)}
                      className="input-dark w-full rounded-md px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#a19d94] mb-1">
                      Servicio aplicable
                    </label>
                    <select
                      value={customServiceId}
                      onChange={(e) => setCustomServiceId(e.target.value)}
                      className="input-dark w-full rounded-md px-3 py-2 text-sm"
                    >
                      <option value="">Cualquier servicio</option>
                      {services.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Beneficiario / Cliente *</label>
              <input
                required
                value={recipientName}
                onChange={(e) => setRecipientName(e.target.value)}
                placeholder="Ej. Andrés Morales"
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Comprador (opcional)</label>
              <input
                value={purchaserName}
                onChange={(e) => setPurchaserName(e.target.value)}
                placeholder="Ej. Sofía López"
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Correo beneficiario</label>
              <input
                type="email"
                value={recipientEmail}
                onChange={(e) => setRecipientEmail(e.target.value)}
                placeholder="cliente@correo.com"
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">WhatsApp beneficiario</label>
              <input
                value={recipientPhone}
                onChange={(e) => setRecipientPhone(e.target.value)}
                placeholder="+52 55 1234 5678"
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
          </div>

          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Título personalizado (ej. Regalo Día del Padre / Bono 5 Cortes)"
            className="input-dark w-full rounded-md px-3 py-2 text-sm"
          />

          <button type="submit" disabled={issuing} className="btn-gold w-full py-2.5 rounded-md text-sm">
            {issuing ? "Generando código..." : "Emitir código canjeable"}
          </button>
        </form>}

        {/* Prepaid Package Templates */}
        <div className="lg:col-span-5 surface-card rounded-xl p-6 space-y-4 h-fit">
          <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
            <Layers className="h-5 w-5 text-[#c9a45c]" />
            Paquetes Prepagados
          </h3>
          <p className="text-xs text-[#a19d94]">
            Crea bonos con descuento (ej. &ldquo;5 cortes con 15% OFF&rdquo;) para vender rápido en recepción.
          </p>

          {allowNew && <form onSubmit={handleCreatePlan} className="space-y-3 border-b border-white/[0.08] pb-4">
            <input
              required
              value={planName}
              onChange={(e) => setPlanName(e.target.value)}
              placeholder="Nombre (ej. Paquete 5 Cortes -15%)"
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] text-[#a19d94] mb-1">Usos</label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  required
                  value={planCredits}
                  onChange={(e) => setPlanCredits(e.target.value)}
                  className="input-dark w-full rounded-md px-2.5 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#a19d94] mb-1">Precio ({currency})</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={planPrice}
                  onChange={(e) => setPlanPrice(e.target.value)}
                  className="input-dark w-full rounded-md px-2.5 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#a19d94] mb-1">Días</label>
                <input
                  type="number"
                  min={7}
                  max={730}
                  value={planValidityDays}
                  onChange={(e) => setPlanValidityDays(e.target.value)}
                  className="input-dark w-full rounded-md px-2.5 py-1.5 text-sm"
                />
              </div>
            </div>
            <select
              value={planServiceId}
              onChange={(e) => setPlanServiceId(e.target.value)}
              className="input-dark w-full rounded-md px-3 py-2 text-xs"
            >
              <option value="">Válido para cualquier servicio</option>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  Solo: {s.name}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={creatingPlan}
              className="btn-ghost w-full py-2 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5"
            >
              <Plus className="h-3.5 w-3.5" />
              {creatingPlan ? "Guardando..." : "Crear plantilla de paquete"}
            </button>
          </form>}

          <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
            {plans.length === 0 ? (
              <p className="text-xs text-[#a19d94]">Aún no hay plantillas creadas.</p>
            ) : (
              plans.map((p) => (
                <div
                  key={p.id}
                  className="rounded-lg border border-white/[0.08] bg-[#111115] px-3 py-2.5 flex items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <p className="font-medium text-[#f4f1ea]">{p.name}</p>
                    <p className="text-[#a19d94] mt-0.5">
                      {p.totalCredits} usos · {formatCurrency(p.priceCents, currency, locale)} ·{" "}
                      {p.serviceName ?? "Cualquier servicio"}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={!allowNew && !p.isActive}
                    onClick={() => handleTogglePlan(p.id, !p.isActive)}
                    className={`px-2 py-1 rounded text-[11px] font-medium ${
                      p.isActive
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-white/5 text-[#a19d94]"
                    }`}
                  >
                    {p.isActive ? "Activo" : "Pausado"}
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Issued Cards & Packages Table */}
      <div className="surface-card rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
            <Ticket className="h-5 w-5 text-[#c9a45c]" />
            Códigos emitidos ({cards.length})
          </h3>
        </div>

        {cards.length === 0 ? (
          <p className="text-sm text-[#a19d94]">
            Aún no has emitido tarjetas de regalo ni paquetes prepagados.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] text-[#a19d94]">
                  <th className="py-2.5 pr-3">Código</th>
                  <th className="py-2.5 pr-3">Tipo / Título</th>
                  <th className="py-2.5 pr-3">Beneficiario</th>
                  <th className="py-2.5 pr-3">Disponible</th>
                  <th className="py-2.5 pr-3">Estado</th>
                  <th className="py-2.5 text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {cards.map((c) => (
                  <tr key={c.id}>
                    <td className="py-3 pr-3 font-mono font-semibold text-[#dfbe7a]">
                      <button
                        type="button"
                        onClick={() => handleCopyCode(c.code)}
                        className="inline-flex items-center gap-1.5 hover:text-[#f4f1ea]"
                        title="Copiar código"
                      >
                        <span>{c.code}</span>
                        {copiedCode === c.code ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5 opacity-70" />
                        )}
                      </button>
                    </td>
                    <td className="py-3 pr-3">
                      <p className="font-medium text-[#f4f1ea]">{c.title}</p>
                      <p className="text-[11px] text-[#a19d94]">
                        {c.type === "GIFT_CARD" ? "Gift Card" : "Paquete Prepagado"}
                        {c.serviceName ? ` · ${c.serviceName}` : ""}
                      </p>
                    </td>
                    <td className="py-3 pr-3">
                      <p className="text-[#f4f1ea]">{c.recipientName}</p>
                      {c.purchaserName && (
                        <p className="text-[11px] text-[#a19d94]">De: {c.purchaserName}</p>
                      )}
                    </td>
                    <td className="py-3 pr-3 font-medium">
                      {c.type === "GIFT_CARD" ? (
                        <span>
                          {formatCurrency(c.remainingBalanceCents, currency, locale)}{" "}
                          <span className="text-[#a19d94]">
                            / {formatCurrency(c.initialBalanceCents, currency, locale)}
                          </span>
                        </span>
                      ) : (
                        <span>
                          {c.remainingCredits}{" "}
                          <span className="text-[#a19d94]">/ {c.totalCredits} usos</span>
                        </span>
                      )}
                    </td>
                    <td className="py-3 pr-3">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-medium ${
                          c.status === "ACTIVE"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : c.status === "DEPLETED"
                              ? "bg-[#c9a45c]/15 text-[#dfbe7a]"
                              : "bg-red-500/15 text-red-300"
                        }`}
                      >
                        {STATUS_LABELS[c.status] ?? c.status}
                      </span>
                    </td>
                    <td className="py-3 text-right">
                      {c.status === "ACTIVE" ? (
                        <button
                          type="button"
                          onClick={() => handleToggleCardStatus(c.id, "CANCELLED")}
                          className="text-[11px] text-red-300 hover:underline"
                        >
                          Cancelar
                        </button>
                      ) : c.status === "CANCELLED" ? (
                        <button
                          type="button"
                          onClick={() => handleToggleCardStatus(c.id, "ACTIVE")}
                          className="text-[11px] text-[#dfbe7a] hover:underline"
                        >
                          Reactivar
                        </button>
                      ) : (
                        <span className="text-[11px] text-[#a19d94]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Recent Redemptions */}
      {redemptions.length > 0 && (
        <div className="surface-card rounded-xl p-6 space-y-3">
          <h3 className="font-serif text-lg font-semibold flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#c9a45c]" />
            Últimos canjes
          </h3>
          <div className="space-y-2">
            {redemptions.slice(0, 12).map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#111115] px-3.5 py-2.5 text-xs"
              >
                <div className="flex items-center gap-2.5">
                  <span className="font-mono font-semibold text-[#dfbe7a]">{r.code}</span>
                  <span className="text-[#f4f1ea]">{r.title}</span>
                  <span className="rounded bg-white/5 px-2 py-0.5 text-[11px] text-[#a19d94]">
                    {CHANNEL_LABELS[r.channel] ?? r.channel}
                  </span>
                </div>
                <div className="text-right">
                  <span className="font-medium text-emerald-300">
                    {r.reversedAt ? "Canje revertido" : r.creditsUsed > 0
                      ? `-${r.creditsUsed} uso (${formatCurrency(r.amountCents, currency, locale)})`
                      : `-${formatCurrency(r.amountCents, currency, locale)}`}
                  </span>
                  <span className="ml-3 text-[11px] text-[#a19d94]">
                    {new Date(r.createdAt).toLocaleDateString(locale)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
