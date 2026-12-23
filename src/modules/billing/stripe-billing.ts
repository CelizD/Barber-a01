import { pool } from "@/db";
import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { calculateCycleQuote } from "./pricing";
import { cycleMonths, type Cycle } from "./lifecycle-policy";
import {
  eligibleTrial,
  invoiceMatches,
  safeStripeUrl,
  stripeBillingEnabled,
  STRIPE_API_VERSION,
  validPeriod,
} from "./stripe-policy";

export const isStripeBillingEnabled = () => stripeBillingEnabled(process.env);
function requireTest() {
  if (!isStripeBillingEnabled()) throw new Error("STRIPE_BILLING_TEST_DISABLED");
}
async function stripe(path: string, form?: URLSearchParams, idempotency?: string) {
  requireTest();
  const headers: Record<string, string> = {
    Authorization: "Bearer " + process.env.SAAS_STRIPE_BILLING_TEST_KEY,
    "Stripe-Version": STRIPE_API_VERSION,
  };
  if (form) headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (idempotency) headers["Idempotency-Key"] = idempotency;
  const res = await fetch("https://api.stripe.com/v1/" + path, {
    method: form ? "POST" : "GET",
    headers,
    body: form,
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!res.ok) throw new Error("STRIPE_REQUEST_REVIEW_REQUIRED");
  const obj = await res.json();
  if (obj?.livemode !== false) throw new Error("STRIPE_NOT_TEST_MODE");
  // Every GET targets a single provider object; never accept another identity.
  if (!form && obj.id !== path.split("/").at(-1)) throw new Error("STRIPE_OBJECT_MISMATCH");
  return obj;
}
function providerId(id: unknown, prefix: string): string {
  if (typeof id !== "string" || !id.startsWith(prefix) || !/^[a-zA-Z0-9_]+$/.test(id))
    throw new Error("INVALID_STRIPE_ID");
  return id;
}
function returnUrl() {
  const u = new URL(process.env.SAAS_STRIPE_BILLING_RETURN_URL ?? "http://localhost:3000");
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) ||
    !["http:", "https:"].includes(u.protocol) ||
    u.username ||
    u.password
  )
    throw new Error("INVALID_RETURN_URL");
  return new URL("/dashboard/owner", u).href;
}
async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const result = await fn(c);
    await c.query("COMMIT");
    return result;
  } catch (error) {
    await c.query("ROLLBACK");
    throw error;
  } finally {
    c.release();
  }
}
async function lockTenant(c: PoolClient, tenantId: string) {
  await c.query("SELECT id FROM public.tenants WHERE id=$1 FOR UPDATE", [tenantId]);
}
async function audit(
  c: PoolClient,
  tenantId: string,
  subscriptionId: string,
  actor: string | null,
  action: string,
  meta: object,
) {
  await c.query(
    "INSERT INTO public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES($1,$2,$3,'saas_subscription',$4,$5)",
    [tenantId, actor, action, subscriptionId, JSON.stringify(meta)],
  );
}
type Contract = {
  subscription_id: string;
  tenant_id: string;
  consent_id: string;
  amount_cents: number;
  currency: string;
  interval_months: number;
  trial_end: Date;
  state: string;
  checkout_id: string | null;
  checkout_url: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  last_event_created: string;
};
async function findContract(c: PoolClient, consentId: string): Promise<Contract | undefined> {
  const {
    rows: [row],
  } = await c.query<Contract>(
    `SELECT b.*,s.tenant_id FROM public.saas_stripe_contracts b JOIN public.saas_subscriptions s ON s.id=b.subscription_id WHERE b.consent_id::text=$1`,
    [consentId],
  );
  if (!row) return;
  await lockTenant(c, row.tenant_id);
  const {
    rows: [locked],
  } = await c.query<Contract>(
    `SELECT b.*,s.tenant_id FROM public.saas_stripe_contracts b JOIN public.saas_subscriptions s ON s.id=b.subscription_id WHERE b.subscription_id=$1 FOR UPDATE OF b,s`,
    [row.subscription_id],
  );
  return locked;
}
type ProviderSubscription = {
  id: string;
  customer: string;
  status: string;
  trial_end: number | null;
  metadata?: { billing_consent_id?: string };
  collection_method?: string;
  items?: {
    has_more: boolean;
    data?: Array<{
      quantity?: number;
      price?: {
        id: string;
        unit_amount?: number;
        currency?: string;
        recurring?: { interval?: string; interval_count?: number };
      };
    }>;
  };
  pause_collection?: unknown;
  discount?: unknown;
  cancel_at_period_end?: boolean;
};
function verifySubscription(sub: ProviderSubscription, b: Contract) {
  const item = sub.items?.data?.[0];
  if (
    sub.metadata?.billing_consent_id !== b.consent_id ||
    sub.collection_method !== "charge_automatically" ||
    sub.items?.data?.length !== 1 ||
    sub.items?.has_more !== false ||
    item?.quantity !== 1 ||
    item.price?.unit_amount !== b.amount_cents ||
    item.price?.currency !== b.currency.toLowerCase() ||
    item.price?.recurring?.interval !== "month" ||
    item.price?.recurring?.interval_count !== b.interval_months ||
    sub.trial_end !== Math.floor(b.trial_end.getTime() / 1000) ||
    sub.pause_collection ||
    sub.discount ||
    (b.stripe_subscription_id !== null && sub.id !== b.stripe_subscription_id) ||
    (b.stripe_customer_id !== null && sub.customer !== b.stripe_customer_id)
  )
    throw new Error("STRIPE_CONTRACT_MISMATCH");
}
export async function startStripeBilling(
  tenantId: string,
  actor: string,
  acceptedAmount: number,
  acceptedCycle: Cycle,
) {
  requireTest();
  const back = returnUrl();
  const b = await tx(async (c) => {
    await lockTenant(c, tenantId);
    const {
      rows: [s],
    } = await c.query(
      `SELECT s.*,p.price_cents,p.currency,t.status AS tenant_status FROM public.saas_subscriptions s
      JOIN public.saas_plans p ON p.id=s.plan_id JOIN public.tenants t ON t.id=s.tenant_id WHERE s.tenant_id=$1 FOR UPDATE OF s`,
      [tenantId],
    );
    if (
      !s ||
      s.status !== "TRIALING" ||
      s.tenant_status !== "ACTIVE" ||
      s.applied_voucher_id ||
      !s.trial_ends_at ||
      s.trial_ends_at.getTime() !== s.current_period_end.getTime() ||
      !eligibleTrial(s.current_period_end, new Date()) ||
      s.currency !== "MXN"
    )
      throw new Error("PILOT_TRIAL_NOT_ELIGIBLE");
    if (
      (await c.query("SELECT 1 FROM public.saas_billing_accounts WHERE subscription_id=$1", [s.id]))
        .rowCount ||
      (await c.query("SELECT 1 FROM public.saas_invoices WHERE subscription_id=$1", [s.id]))
        .rowCount
    )
      throw new Error("EXISTING_BILLING_REVIEW_REQUIRED");
    const amount = calculateCycleQuote(s.price_cents, s.billing_cycle).billedTotalCents;
    if (
      amount !== acceptedAmount ||
      s.billing_cycle !== acceptedCycle ||
      amount <= 0 ||
      s.effective_price_cents !== amount
    )
      throw new Error("QUOTE_CHANGED");
    const {
      rows: [existing],
    } = await c.query<Contract>(
      "SELECT * FROM public.saas_stripe_contracts WHERE subscription_id=$1",
      [s.id],
    );
    if (existing) {
      if (existing.state === "READY" && existing.checkout_url) return existing;
      throw new Error("CHECKOUT_REVIEW_REQUIRED");
    }
    const {
      rows: [created],
    } = await c.query<Contract>(
      `INSERT INTO public.saas_stripe_contracts(subscription_id,consent_user_id,amount_cents,currency,interval_months,trial_end)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
      [s.id, actor, amount, s.currency, cycleMonths[acceptedCycle], s.current_period_end],
    );
    await audit(c, tenantId, s.id, actor, "SAAS_STRIPE_TEST_CONSENT", {
      amountCents: amount,
      cycle: acceptedCycle,
      trialEnd: s.current_period_end,
      consentId: created.consent_id,
    });
    return created;
  });
  if (b.state === "READY") return { url: safeStripeUrl(b.checkout_url, "checkout.stripe.com") };
  const form = new URLSearchParams({
    mode: "subscription",
    success_url: back,
    cancel_url: back,
    "payment_method_types[0]": "card",
    payment_method_collection: "always",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "mxn",
    "line_items[0][price_data][unit_amount]": String(b.amount_cents),
    "line_items[0][price_data][recurring][interval]": "month",
    "line_items[0][price_data][recurring][interval_count]": String(b.interval_months),
    "line_items[0][price_data][product_data][name]": "BARBERTHEUS SaaS TEST",
    "subscription_data[trial_end]": String(Math.floor(b.trial_end.getTime() / 1000)),
    "subscription_data[metadata][billing_consent_id]": b.consent_id,
    "metadata[billing_consent_id]": b.consent_id,
    allow_promotion_codes: "false",
  });
  // CREATING is durable: never repeat an ambiguous external request.
  const checkout = await stripe("checkout/sessions", form, "barber-billing-" + b.consent_id);
  const id = providerId(checkout.id, "cs_test_"),
    url = safeStripeUrl(checkout.url, "checkout.stripe.com");
  const stored = await pool.query(
    "UPDATE public.saas_stripe_contracts SET state='READY',checkout_id=$2,checkout_url=$3 WHERE consent_id=$1 AND state='CREATING'",
    [b.consent_id, id, url],
  );
  if (stored.rowCount !== 1) throw new Error("CHECKOUT_REVIEW_REQUIRED");
  return { url };
}
export async function createBillingPortal(tenantId: string) {
  requireTest();
  const {
    rows: [b],
  } = await pool.query(
    `SELECT b.stripe_customer_id FROM public.saas_stripe_contracts b JOIN public.saas_subscriptions s ON s.id=b.subscription_id WHERE s.tenant_id=$1 AND b.state='LINKED'`,
    [tenantId],
  );
  if (!b) throw new Error("STRIPE_CONTRACT_NOT_LINKED");
  const config = providerId(process.env.SAAS_STRIPE_BILLING_PORTAL_CONFIG, "bpc_");
  const portalConfig = await stripe("billing_portal/configurations/" + config);
  if (
    !portalConfig.active ||
    portalConfig.features?.subscription_update?.enabled !== false ||
    portalConfig.features?.subscription_cancel?.enabled !== true ||
    portalConfig.features?.subscription_cancel?.mode !== "at_period_end" ||
    portalConfig.features?.payment_method_update?.enabled !== true ||
    portalConfig.features?.invoice_history?.enabled !== true ||
    portalConfig.login_page?.enabled !== false
  )
    throw new Error("UNSAFE_PORTAL_CONFIG");
  const portal = await stripe(
    "billing_portal/sessions",
    new URLSearchParams({
      customer: providerId(b.stripe_customer_id, "cus_"),
      configuration: config,
      return_url: returnUrl(),
    }),
  );
  return { url: safeStripeUrl(portal.url, "billing.stripe.com") };
}
type EventInput = { id: string; type: string; created: number; object: { id?: unknown } };
async function notice(c: PoolClient, b: Contract, type: string, source: string) {
  await c.query(
    "INSERT INTO public.saas_billing_notices(subscription_id,notice_type,source_key) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
    [b.subscription_id, type, source],
  );
}
async function recordEvent(c: PoolClient, b: Contract, e: EventInput) {
  return (
    (
      await c.query(
        "INSERT INTO public.saas_stripe_events(event_id,subscription_id,event_type,provider_created) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING event_id",
        [e.id, b.subscription_id, e.type, e.created],
      )
    ).rowCount === 1
  );
}
async function synchronizeStatus(
  c: PoolClient,
  b: Contract,
  sub: ProviderSubscription,
  e: EventInput,
  retry: number | null = null,
) {
  if (e.created < Number(b.last_event_created)) return;
  const state = (
    {
      trialing: "TRIALING",
      active: "ACTIVE",
      past_due: "PAST_DUE",
      unpaid: "PAST_DUE",
      canceled: "CANCELLED",
      incomplete_expired: "CANCELLED",
      paused: "PAST_DUE",
    } as Record<string, string>
  )[sub.status];
  if (!state) throw new Error("SUBSCRIPTION_STATE_REVIEW_REQUIRED");
  // ACTIVE is granted only by a verified paid invoice; subscription.updated alone is not evidence of payment.
  if (state !== "ACTIVE")
    await c.query("UPDATE public.saas_subscriptions SET status=$2,updated_at=now() WHERE id=$1", [
      b.subscription_id,
      state,
    ]);
  await c.query(
    "UPDATE public.saas_stripe_contracts SET provider_status=$2,cancel_at_period_end=$3,last_event_created=$4,next_retry_at=CASE WHEN $2 IN ('active','canceled','incomplete_expired') THEN NULL ELSE coalesce($5,next_retry_at) END WHERE subscription_id=$1",
    [
      b.subscription_id,
      sub.status,
      sub.cancel_at_period_end === true,
      e.created,
      retry && Number.isSafeInteger(retry) ? new Date(retry * 1000) : null,
    ],
  );
  if (state === "CANCELLED") await notice(c, b, "CANCELLED", sub.id);
}
export async function handleStripeBillingEvent(e: EventInput) {
  requireTest();
  providerId(e.id, "evt_");
  if (!Number.isSafeInteger(e.created) || e.created <= 0) throw new Error("INVALID_EVENT");
  if (
    (await pool.query("SELECT 1 FROM public.saas_stripe_events WHERE event_id=$1", [e.id])).rowCount
  )
    return { duplicate: true };
  if (e.type === "checkout.session.completed") {
    const checkout = await stripe("checkout/sessions/" + providerId(e.object.id, "cs_test_"));
    if (checkout.status !== "complete" || checkout.mode !== "subscription")
      throw new Error("INVALID_CHECKOUT");
    const consent = checkout.metadata?.billing_consent_id;
    if (typeof consent !== "string") return { ignored: true };
    return tx(async (c) => {
      const b = await findContract(c, consent);
      if (!b) return { ignored: true };
      const knownCheckout = b.checkout_id === checkout.id && ["READY", "LINKED"].includes(b.state);
      // A signed completed event can recover a creation acknowledgement lost after Stripe
      // accepted the request. Never create another Checkout.
      const ambiguousCreation = b.state === "CREATING" && b.checkout_id === null;
      if (!knownCheckout && !ambiguousCreation) throw new Error("CHECKOUT_NOT_LINKED");
      const sub = await stripe("subscriptions/" + providerId(checkout.subscription, "sub_"));
      verifySubscription(sub, b);
      if (sub.customer !== checkout.customer) throw new Error("CUSTOMER_MISMATCH");
      if (!(await recordEvent(c, b, e))) return { duplicate: true };
      await c.query(
        "UPDATE public.saas_stripe_contracts SET state='LINKED',stripe_subscription_id=$2,stripe_customer_id=$3,checkout_id=$4,checkout_url=NULL WHERE subscription_id=$1",
        [b.subscription_id, sub.id, providerId(sub.customer, "cus_"), checkout.id],
      );
      await synchronizeStatus(c, b, sub, e);
      await audit(c, b.tenant_id, b.subscription_id, null, "SAAS_STRIPE_TEST_LINKED", {
        eventId: e.id,
        recovered: ambiguousCreation,
      });
      return { linked: true };
    });
  }
  if (e.type === "charge.refunded" || e.type === "refund.updated" || e.type === "refund.created")
    return reconcileStripeRefundEvent(e);
  if (
    ![
      "invoice.paid",
      "invoice.payment_failed",
      "customer.subscription.updated",
      "customer.subscription.deleted",
    ].includes(e.type)
  )
    return { ignored: true };
  const invoiceEvent = e.type.startsWith("invoice.");
  let inv = invoiceEvent ? await stripe("invoices/" + providerId(e.object.id, "in_")) : null;
  const subId = invoiceEvent ? inv.subscription : e.object.id;
  if (!subId) return { ignored: true };
  let sub = await stripe("subscriptions/" + providerId(subId, "sub_"));
  const consent = sub.metadata?.billing_consent_id;
  if (typeof consent !== "string") return { ignored: true };
  return tx(async (c) => {
    const b = await findContract(c, consent);
    if (!b) return { ignored: true };
    if (b.state !== "LINKED") throw new Error("CHECKOUT_NOT_LINKED");
    sub = await stripe("subscriptions/" + providerId(subId, "sub_"));
    verifySubscription(sub, b);
    if (!(await recordEvent(c, b, e))) return { duplicate: true };
    if (inv) {
      inv = await stripe("invoices/" + providerId(inv.id, "in_"));
      if (
        inv.customer !== b.stripe_customer_id ||
        inv.subscription !== b.stripe_subscription_id ||
        inv.collection_method !== "charge_automatically"
      )
        throw new Error("INVOICE_MISMATCH");
      if (inv.total === 0 && inv.amount_due === 0 && inv.status === "paid") {
        if (inv.amount_paid !== 0 || inv.currency !== b.currency.toLowerCase())
          throw new Error("INVOICE_AMOUNT_REVIEW_REQUIRED");
        await synchronizeStatus(c, b, sub, e);
        return { trialInvoice: true };
      }
      const line = inv.lines?.data?.[0];
      if (
        inv.lines?.has_more !== false ||
        inv.lines?.data?.length !== 1 ||
        line?.type !== "subscription" ||
        line?.proration ||
        line?.quantity !== 1 ||
        line.price?.id !== sub.items.data[0].price.id ||
        !invoiceMatches({
          amount: inv.total,
          currency: inv.currency,
          expectedAmount: b.amount_cents,
          expectedCurrency: b.currency,
          paid: inv.amount_paid,
          due: inv.amount_due,
          paidStatus: inv.status === "paid",
          intent: inv.payment_intent,
        })
      )
        throw new Error("INVOICE_AMOUNT_REVIEW_REQUIRED");
      const period = validPeriod(line.period.start, line.period.end);
      if (
        period.start < b.trial_end &&
        period.start.getTime() !== Math.floor(b.trial_end.getTime() / 1000) * 1000
      )
        throw new Error("INVOICE_PERIOD_MISMATCH");
      let {
        rows: [local],
      } = await c.query("SELECT * FROM public.saas_stripe_invoices WHERE stripe_invoice_id=$1", [
        inv.id,
      ]);
      if (!local) {
        const invoiceId = randomUUID();
        await c.query(
          `INSERT INTO public.saas_invoices(id,tenant_id,subscription_id,invoice_number,amount_cents,currency,status,period_label)
          VALUES($1,$2,$3,$4,$5,$6,'OPEN',$7)`,
          [
            invoiceId,
            b.tenant_id,
            b.subscription_id,
            "ST-" + invoiceId,
            b.amount_cents,
            b.currency,
            period.start.toISOString().slice(0, 10) + " / " + period.end.toISOString().slice(0, 10),
          ],
        );
        const r = await c.query(
          "INSERT INTO public.saas_stripe_invoices(stripe_invoice_id,subscription_id,invoice_id,period_start,period_end) VALUES($1,$2,$3,$4,$5) RETURNING *",
          [inv.id, b.subscription_id, invoiceId, period.start, period.end],
        );
        local = r.rows[0];
      }
      if (
        local.subscription_id !== b.subscription_id ||
        local.period_start.getTime() !== period.start.getTime() ||
        local.period_end.getTime() !== period.end.getTime()
      )
        throw new Error("INVOICE_BINDING_MISMATCH");
      if (inv.status === "paid") {
        const pi = await stripe("payment_intents/" + providerId(inv.payment_intent, "pi_"));
        if (
          pi.status !== "succeeded" ||
          pi.amount_received !== b.amount_cents ||
          pi.currency !== b.currency.toLowerCase() ||
          pi.customer !== b.stripe_customer_id
        )
          throw new Error("PAYMENT_INTENT_MISMATCH");
        if (local.payment_intent_id && local.payment_intent_id !== pi.id)
          throw new Error("PAYMENT_INTENT_CHANGED");
        await c.query(
          "UPDATE public.saas_stripe_invoices SET payment_intent_id=$2 WHERE stripe_invoice_id=$1",
          [inv.id, pi.id],
        );
        await c.query(
          "INSERT INTO public.saas_billing_receipts(invoice_id,provider,reference) VALUES($1,'STRIPE_TEST',$2) ON CONFLICT(invoice_id) DO NOTHING",
          [local.invoice_id, pi.id],
        );
        await c.query(
          "UPDATE public.saas_invoices SET status='PAID',paid_at=coalesce(paid_at,now()) WHERE id=$1",
          [local.invoice_id],
        );
        if (sub.status === "active")
          await c.query(
            `UPDATE public.saas_subscriptions SET status='ACTIVE',current_period_start=$2,current_period_end=$3,effective_price_cents=$4,updated_at=now()
          WHERE id=$1 AND current_period_end<=$3`,
            [b.subscription_id, period.start, period.end, b.amount_cents],
          );
      } else if (e.type === "invoice.payment_failed") {
        await notice(c, b, "PAYMENT_FAILED", inv.id);
      }
      await synchronizeStatus(c, b, sub, e, inv.next_payment_attempt);
    } else await synchronizeStatus(c, b, sub, e);
    await audit(c, b.tenant_id, b.subscription_id, null, "SAAS_STRIPE_TEST_EVENT", {
      eventId: e.id,
      type: e.type,
    });
    return { ok: true };
  });
}

export async function requestStripeTestRefund(
  invoiceId: string,
  actor: string,
  expectedAmount: number,
) {
  requireTest();
  const claim = await tx(async (c) => {
    const {
      rows: [row],
    } = await c.query(
      `SELECT i.*,b.consent_id,s.tenant_id,inv.amount_cents,inv.status AS invoice_status
      FROM public.saas_stripe_invoices i JOIN public.saas_stripe_contracts b ON b.subscription_id=i.subscription_id
      JOIN public.saas_subscriptions s ON s.id=i.subscription_id JOIN public.saas_invoices inv ON inv.id=i.invoice_id WHERE i.invoice_id=$1`,
      [invoiceId],
    );
    if (
      !row ||
      row.invoice_status !== "PAID" ||
      row.amount_cents !== expectedAmount ||
      !row.payment_intent_id ||
      row.refunded_cents !== 0
    )
      throw new Error("REFUND_REVIEW_REQUIRED");
    const b = await findContract(c, row.consent_id);
    if (!b) throw new Error("CONTRACT_NOT_FOUND");
    const {
      rows: [fresh],
    } = await c.query(
      "SELECT refunded_cents FROM public.saas_stripe_invoices WHERE stripe_invoice_id=$1 FOR UPDATE",
      [row.stripe_invoice_id],
    );
    if (fresh.refunded_cents !== 0) throw new Error("REFUND_REVIEW_REQUIRED");
    const pi = await stripe("payment_intents/" + providerId(row.payment_intent_id, "pi_"));
    const charge = await stripe("charges/" + providerId(pi.latest_charge, "ch_"));
    if (
      pi.status !== "succeeded" ||
      pi.amount_received !== expectedAmount ||
      pi.customer !== b.stripe_customer_id ||
      pi.currency !== b.currency.toLowerCase() ||
      charge.customer !== b.stripe_customer_id ||
      charge.currency !== b.currency.toLowerCase() ||
      charge.payment_intent !== pi.id ||
      charge.amount_refunded !== 0 ||
      charge.amount !== expectedAmount
    )
      throw new Error("REFUND_REVIEW_REQUIRED");
    const {
      rows: [refund],
    } = await c.query(
      "INSERT INTO public.saas_stripe_refunds(stripe_invoice_id,amount_cents,actor_user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id",
      [row.stripe_invoice_id, expectedAmount, actor],
    );
    if (!refund) throw new Error("REFUND_ALREADY_CLAIMED");
    await audit(c, b.tenant_id, b.subscription_id, actor, "SAAS_STRIPE_TEST_REFUND_CLAIMED", {
      invoiceId,
      amountCents: expectedAmount,
      refundId: refund.id,
    });
    return { id: refund.id, pi: pi.id };
  });
  const refund = await stripe(
    "refunds",
    new URLSearchParams({
      payment_intent: claim.pi,
      amount: String(expectedAmount),
      "metadata[barber_refund_id]": claim.id,
    }),
    "barber-refund-" + claim.id,
  );
  if (
    refund.payment_intent !== claim.pi ||
    refund.amount !== expectedAmount ||
    !["pending", "succeeded", "failed", "canceled", "requires_action"].includes(refund.status)
  )
    throw new Error("REFUND_REVIEW_REQUIRED");
  const result = await pool.query(
    "UPDATE public.saas_stripe_refunds SET stripe_refund_id=$2,status=$3 WHERE id=$1 AND status='CREATING'",
    [claim.id, providerId(refund.id, "re_"), refund.status],
  );
  if (result.rowCount !== 1) {
    const check = await pool.query(
      "SELECT 1 FROM public.saas_stripe_refunds WHERE id=$1 AND stripe_refund_id=$2",
      [claim.id, refund.id],
    );
    if (!check.rowCount) throw new Error("REFUND_RECONCILIATION_REQUIRED");
  }
  // A refund does not automatically revoke paid coverage; the event handler records the actual refunded total.
  return { status: refund.status };
}

async function reconcileStripeRefundEvent(e: EventInput) {
  const refund = e.type.startsWith("refund.")
    ? await stripe("refunds/" + providerId(e.object.id, "re_"))
    : null;
  const charge = await stripe("charges/" + providerId(refund ? refund.charge : e.object.id, "ch_"));
  if (!charge.payment_intent) return { ignored: true };
  return tx(async (c) => {
    const {
      rows: [row],
    } = await c.query(
      `SELECT i.*,b.consent_id,inv.amount_cents FROM public.saas_stripe_invoices i JOIN public.saas_stripe_contracts b ON b.subscription_id=i.subscription_id
      JOIN public.saas_invoices inv ON inv.id=i.invoice_id WHERE i.payment_intent_id=$1`,
      [charge.payment_intent],
    );
    if (!row) return { ignored: true };
    const b = await findContract(c, row.consent_id);
    if (!b) throw new Error("CONTRACT_NOT_FOUND");
    if (
      charge.customer !== b.stripe_customer_id ||
      charge.amount !== row.amount_cents ||
      charge.currency !== b.currency.toLowerCase() ||
      !Number.isSafeInteger(charge.amount_refunded) ||
      charge.amount_refunded < 0 ||
      charge.amount_refunded > row.amount_cents
    )
      throw new Error("REFUND_MISMATCH");
    if (!(await recordEvent(c, b, e))) return { duplicate: true };
    if (refund && refund.metadata?.barber_refund_id) {
      const r = await c.query(
        `UPDATE public.saas_stripe_refunds SET stripe_refund_id=$2,status=$3
        WHERE id::text=$1 AND stripe_invoice_id=$4 AND amount_cents=$5 AND (stripe_refund_id IS NULL OR stripe_refund_id=$2)`,
        [
          refund.metadata.barber_refund_id,
          refund.id,
          refund.status,
          row.stripe_invoice_id,
          refund.amount,
        ],
      );
      if (r.rowCount !== 1) throw new Error("REFUND_BINDING_MISMATCH");
    }
    await c.query(
      "UPDATE public.saas_stripe_invoices SET refunded_cents=greatest(refunded_cents,$2) WHERE stripe_invoice_id=$1",
      [row.stripe_invoice_id, charge.amount_refunded],
    );
    await notice(c, b, "REFUND_REVIEW", row.stripe_invoice_id);
    await audit(c, b.tenant_id, b.subscription_id, null, "SAAS_STRIPE_TEST_REFUND_RECONCILED", {
      eventId: e.id,
      refundedCents: charge.amount_refunded,
    });
    return { ok: true };
  });
}
// Re-read a provider event by ID for manual replay, not an arbitrary caller-supplied payload.
export async function replayStripeEvent(eventId: string) {
  const e = await stripe("events/" + providerId(eventId, "evt_"));
  if (e.account || e.id !== eventId) throw new Error("EVENT_ACCOUNT_MISMATCH");
  return handleStripeBillingEvent({
    id: e.id,
    type: e.type,
    created: e.created,
    object: e.data.object,
  });
}
export async function refreshBillingNotices() {
  requireTest();
  const result =
    await pool.query(`INSERT INTO public.saas_billing_notices(subscription_id,notice_type,source_key)
    SELECT s.id,'UPCOMING',extract(epoch from s.current_period_end)::text FROM public.saas_subscriptions s JOIN public.saas_stripe_contracts b ON b.subscription_id=s.id
    WHERE b.state='LINKED' AND b.cancel_at_period_end=false AND s.status IN ('ACTIVE','TRIALING') AND s.current_period_end>now() AND s.current_period_end<=now()+interval '3 days'
    ON CONFLICT DO NOTHING`);
  return { created: result.rowCount ?? 0 };
}
export async function ownerBillingOverview(tenantId: string) {
  const {
    rows: [s],
  } = await pool.query(
    `SELECT s.id,s.status,s.billing_cycle,s.current_period_end,s.effective_price_cents,p.currency,p.price_cents,
    b.state,b.provider_status,b.cancel_at_period_end,b.next_retry_at,b.stripe_subscription_id
    FROM public.saas_subscriptions s JOIN public.saas_plans p ON p.id=s.plan_id
    LEFT JOIN public.saas_stripe_contracts b ON b.subscription_id=s.id WHERE s.tenant_id=$1`,
    [tenantId],
  );
  if (!s)
    return {
      subscription: null,
      invoices: [],
      notices: [],
      testEnabled: isStripeBillingEnabled(),
      fiscal: null,
    };
  const [invoices, notices, fiscal] = await Promise.all([
    pool.query(
      `SELECT i.id,i.invoice_number,i.amount_cents,i.currency,i.status,i.period_label,i.paid_at,coalesce(si.refunded_cents,0) AS refunded_cents
      FROM public.saas_invoices i LEFT JOIN public.saas_stripe_invoices si ON si.invoice_id=i.id WHERE i.tenant_id=$1 ORDER BY i.issued_at DESC LIMIT 20`,
      [tenantId],
    ),
    pool.query(
      "SELECT id,notice_type,created_at FROM public.saas_billing_notices WHERE subscription_id=$1 ORDER BY created_at DESC LIMIT 20",
      [s.id],
    ),
    pool.query(
      "SELECT rfc,legal_name,postal_code,tax_regime,cfdi_use FROM public.saas_fiscal_receivers WHERE tenant_id=$1",
      [tenantId],
    ),
  ]);
  return {
    subscription: {
      status: s.status,
      cycle: s.billing_cycle,
      periodEnd: s.current_period_end,
      amountCents: calculateCycleQuote(s.price_cents, s.billing_cycle).billedTotalCents,
      currency: s.currency,
      state: s.state,
      providerStatus: s.provider_status,
      cancelAtPeriodEnd: s.cancel_at_period_end,
      nextRetryAt: s.next_retry_at,
    },
    invoices: invoices.rows,
    notices: notices.rows,
    fiscal: fiscal.rows[0] ?? null,
    testEnabled: isStripeBillingEnabled(),
  };
}
export async function saveFiscalReceiver(
  tenantId: string,
  actor: string,
  fields: {
    rfc: string;
    legalName: string;
    postalCode: string;
    taxRegime: string;
    cfdiUse: string;
  },
) {
  await tx(async (c) => {
    await lockTenant(c, tenantId);
    await c.query(
      `INSERT INTO public.saas_fiscal_receivers(tenant_id,rfc,legal_name,postal_code,tax_regime,cfdi_use) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(tenant_id) DO UPDATE SET rfc=excluded.rfc,legal_name=excluded.legal_name,postal_code=excluded.postal_code,tax_regime=excluded.tax_regime,cfdi_use=excluded.cfdi_use,updated_at=now()`,
      [tenantId, fields.rfc, fields.legalName, fields.postalCode, fields.taxRegime, fields.cfdiUse],
    );
    const {
      rows: [s],
    } = await c.query("SELECT id FROM public.saas_subscriptions WHERE tenant_id=$1", [tenantId]);
    if (s) await audit(c, tenantId, s.id, actor, "SAAS_FISCAL_RECEIVER_UPDATED", {});
  });
}
