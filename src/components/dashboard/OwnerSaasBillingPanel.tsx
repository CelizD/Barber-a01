"use client";
import { useEffect, useState } from "react";
type Fiscal = {
  rfc: string;
  legal_name: string;
  postal_code: string;
  tax_regime: string;
  cfdi_use: string;
};
type View = {
  subscription: null | {
    status: string;
    cycle: string;
    periodEnd: string;
    amountCents: number;
    currency: string;
    state: string | null;
    providerStatus: string | null;
    cancelAtPeriodEnd: boolean;
    nextRetryAt: string | null;
  };
  invoices: {
    id: string;
    invoice_number: string;
    amount_cents: number;
    currency: string;
    status: string;
    period_label: string;
    refunded_cents: number;
  }[];
  notices: { id: string; notice_type: string; created_at: string }[];
  fiscal: Fiscal | null;
  testEnabled: boolean;
};
const emptyFiscal = { rfc: "", legal_name: "", postal_code: "", tax_regime: "", cfdi_use: "" };
const labels: Record<string, string> = {
  UPCOMING: "Próximo vencimiento",
  PAYMENT_FAILED: "Pago rechazado; revisa tu método de pago",
  CANCELLED: "Suscripción cancelada",
  REFUND_REVIEW: "Reembolso en revisión",
};
function money(cents: number, currency: string) {
  return new Intl.NumberFormat("es-MX", { style: "currency", currency }).format(cents / 100);
}
export function OwnerSaasBillingPanel() {
  const [view, setView] = useState<View | null>(null),
    [busy, setBusy] = useState(false),
    [feedback, setFeedback] = useState(""),
    [consent, setConsent] = useState(false),
    [fiscal, setFiscal] = useState<Fiscal>(emptyFiscal);
  async function load() {
    try {
      const res = await fetch("/api/tenant/billing", { cache: "no-store" });
      if (!res.ok) throw new Error();
      const data: View = await res.json();
      setView(data);
      setFiscal(data.fiscal ?? emptyFiscal);
    } catch {
      setFeedback("No fue posible consultar la facturación.");
    }
  }
  useEffect(() => {
    void load();
  }, []);
  async function act(body: Record<string, unknown>) {
    setBusy(true);
    setFeedback("");
    try {
      const r = await fetch("/api/tenant/billing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error ?? "Operación no completada");
      if (data.url) {
        const u = new URL(data.url);
        if (
          u.protocol !== "https:" ||
          !["checkout.stripe.com", "billing.stripe.com"].includes(u.hostname) ||
          u.username ||
          u.password
        )
          throw new Error("Destino inválido");
        window.location.assign(u.href);
        return;
      }
      setFeedback("Datos guardados.");
      await load();
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : "Operación no completada");
    } finally {
      setBusy(false);
    }
  }
  const s = view?.subscription;
  return (
    <section className="surface-card rounded-xl p-5 space-y-5 mt-4">
      <h2 className="text-xl font-semibold">Facturación de mi suscripción</h2>
      {feedback && (
        <p role="status" className="text-sm text-amber-300">
          {feedback}
        </p>
      )}
      {s && (
        <div className="flex flex-wrap gap-5 text-sm">
          <div>
            <p className="text-[#a19d94]">Estado</p>
            <p>
              {s.status}
              {s.cancelAtPeriodEnd ? " · Cancelación al vencimiento" : ""}
            </p>
          </div>
          <div>
            <p className="text-[#a19d94]">Próximo ciclo</p>
            <p>
              {money(s.amountCents, s.currency)} · {s.cycle}
            </p>
          </div>
          <div>
            <p className="text-[#a19d94]">Vence</p>
            <p>{new Date(s.periodEnd).toLocaleDateString("es-MX")}</p>
          </div>
          {s.nextRetryAt && (
            <div>
              <p className="text-[#a19d94]">Próximo intento Stripe</p>
              <p>{new Date(s.nextRetryAt).toLocaleString("es-MX")}</p>
            </div>
          )}
        </div>
      )}
      {view?.testEnabled && s && (
        <div className="space-y-3 border border-amber-400/30 rounded-lg p-3">
          <p className="text-amber-300 text-sm">
            Stripe Billing TEST — tarjetas ficticias, sin cobros reales.
          </p>
          {s.state === "LINKED" ? (
            <button
              disabled={busy}
              className="btn-ghost px-3 py-2 rounded"
              onClick={() => act({ action: "portal" })}
            >
              Abrir portal Stripe TEST
            </button>
          ) : s.state === "CREATING" || s.state === "REVIEW" ? (
            <p className="text-sm">
              Configuración pendiente de revisión. No se creará una segunda suscripción.
            </p>
          ) : (
            s.status === "TRIALING" && (
              <>
                <label className="flex gap-2 items-start text-sm">
                  <input
                    type="checkbox"
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                  />
                  <span>
                    Acepto la renovación recurrente de prueba por {money(s.amountCents, s.currency)}
                    , ciclo {s.cycle}, después de mi prueba gratuita. Podré cancelar al finalizar el
                    período.
                  </span>
                </label>
                <button
                  type="button"
                  className="btn-gold rounded px-3 py-2"
                  disabled={!consent || busy}
                  onClick={() =>
                    act({
                      action: "checkout",
                      consent: true,
                      amountCents: s.amountCents,
                      cycle: s.cycle,
                    })
                  }
                >
                  Autorizar tarjeta de prueba
                </button>
              </>
            )
          )}
        </div>
      )}
      {!!view?.notices.length && (
        <div>
          <h3 className="font-semibold">Avisos</h3>
          <ul className="divide-y divide-white/10 text-sm">
            {view.notices.map((n) => (
              <li key={n.id} className="py-2">
                {labels[n.notice_type] ?? n.notice_type} ·{" "}
                {new Date(n.created_at).toLocaleDateString("es-MX")}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <h3 className="font-semibold">Facturas y reembolsos</h3>
        {view?.invoices.length ? (
          <ul className="divide-y divide-white/10 text-sm">
            {view.invoices.map((i) => (
              <li key={i.id} className="py-2 flex flex-wrap justify-between gap-2">
                <span>
                  {i.invoice_number} · {i.period_label}
                </span>
                <span>
                  {money(i.amount_cents, i.currency)} · {i.status}
                  {i.refunded_cents > 0
                    ? " · Reembolsado " + money(i.refunded_cents, i.currency)
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[#a19d94]">Sin facturas registradas.</p>
        )}
      </div>
      {view && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void act({
              action: "fiscal",
              rfc: fiscal.rfc,
              legalName: fiscal.legal_name,
              postalCode: fiscal.postal_code,
              taxRegime: fiscal.tax_regime,
              cfdiUse: fiscal.cfdi_use,
            });
          }}
        >
          <h3 className="font-semibold">Datos fiscales del receptor</h3>
          <p className="text-sm text-[#a19d94]">
            Preparación de facturación SaaS; aún no genera CFDI timbrado.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ["rfc", "RFC", 13],
                ["legal_name", "Razón social", 180],
                ["postal_code", "Código postal", 5],
                ["tax_regime", "Régimen fiscal", 3],
                ["cfdi_use", "Uso CFDI", 3],
              ] as const
            ).map(([key, label, max]) => (
              <label key={key} className="text-xs space-y-1">
                <span>{label}</span>
                <input
                  className="input-dark rounded px-3 py-2 w-full"
                  required
                  maxLength={max}
                  value={fiscal[key]}
                  onChange={(e) => setFiscal({ ...fiscal, [key]: e.target.value })}
                />
              </label>
            ))}
          </div>
          <button disabled={busy} className="btn-ghost px-3 py-2 rounded" type="submit">
            Guardar datos fiscales
          </button>
        </form>
      )}
    </section>
  );
}
