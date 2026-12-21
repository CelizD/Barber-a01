import { pool } from "@/db";
import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { calculateCycleQuote } from "./pricing";
import { graceExpired, invoiceAmount, nextPeriod, type Cycle } from "./lifecycle-policy";

type Contract = {
  id: string;
  tenant_id: string;
  tenant_status: string;
  status: string;
  billing_cycle: Cycle;
  effective_price_cents: number;
  current_period_end: Date;
  price_cents: number;
  currency: string;
  first_cycle: boolean | null;
  suspended_by_billing: boolean | null;
};
async function tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const result = await fn(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
async function contract(c: PoolClient, tenantId: string): Promise<Contract> {
  // All commercial changes serialize on the tenant row (same order as staff plan changes).
  await c.query("SELECT id FROM public.tenants WHERE id=$1 FOR UPDATE", [tenantId]);
  const { rows } = await c.query<Contract>(
    `SELECT s.id,s.tenant_id,t.status AS tenant_status,s.status,s.billing_cycle,
    s.effective_price_cents,s.current_period_end,p.price_cents,p.currency,a.first_cycle,a.suspended_by_billing
    FROM public.saas_subscriptions s JOIN public.tenants t ON t.id=s.tenant_id
    JOIN public.saas_plans p ON p.id=s.plan_id LEFT JOIN public.saas_billing_accounts a ON a.subscription_id=s.id
    WHERE s.tenant_id=$1 FOR UPDATE OF s`,
    [tenantId],
  );
  if (!rows[0]) throw new Error("SUBSCRIPTION_NOT_FOUND");
  return rows[0];
}
async function audit(
  c: PoolClient,
  s: Contract,
  action: string,
  actor: string | null,
  details: object,
) {
  await c.query(
    "INSERT INTO public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES($1,$2,$3,'saas_subscription',$4,$5)",
    [s.tenant_id, actor, action, s.id, JSON.stringify(details)],
  );
}
export async function enrollBilling(tenantId: string, actor: string) {
  return tx(async (c) => {
    const s = await contract(c, tenantId);
    if ((await c.query("SELECT 1 FROM public.saas_stripe_contracts WHERE subscription_id=$1",[s.id])).rowCount) throw new Error("STRIPE_MANAGED_SUBSCRIPTION");
    if (s.first_cycle !== null) return { enrolled: true };
    if (s.tenant_status !== "ACTIVE" || !["TRIALING", "ACTIVE"].includes(s.status))
      throw new Error("SUBSCRIPTION_REVIEW_REQUIRED");
    if (s.status === "ACTIVE" && s.current_period_end < new Date())
      throw new Error("LEGACY_PERIOD_REVIEW_REQUIRED");
    // Old invoices may cover unknown periods. Do not guess whether an unpaid one duplicates a future cycle.
    const open = await c.query(
      "SELECT 1 FROM public.saas_invoices WHERE subscription_id=$1 AND status='OPEN' LIMIT 1",
      [s.id],
    );
    if (open.rowCount) throw new Error("LEGACY_OPEN_INVOICE_REVIEW_REQUIRED");
    await c.query(
      "INSERT INTO public.saas_billing_accounts(subscription_id,first_cycle) VALUES($1,$2)",
      [s.id, s.status === "TRIALING"],
    );
    await audit(c, s, "SAAS_BILLING_ENROLLED", actor, { firstCycle: s.status === "TRIALING" });
    return { enrolled: true };
  });
}
type CycleRow = {
  id: string;
  subscription_id: string;
  invoice_id: string;
  period_start: Date;
  period_end: Date;
  amount_cents: number;
  currency: string;
  status: string;
  checkout_state: string;
  checkout_session_id: string | null;
  payment_provider: string | null;
  payment_reference: string | null;
};
async function currentCycle(c: PoolClient, s: Contract): Promise<CycleRow | undefined> {
  const { rows } = await c.query<CycleRow>(
    `SELECT b.*,i.amount_cents,i.currency,i.status FROM public.saas_billing_cycles b
    JOIN public.saas_invoices i ON i.id=b.invoice_id WHERE b.subscription_id=$1 AND b.period_start=$2 FOR UPDATE OF b,i`,
    [s.id, s.current_period_end],
  );
  return rows[0];
}
async function settle(
  c: PoolClient,
  s: Contract,
  b: CycleRow,
  provider: "MANUAL" | "FREE" | "STRIPE_TEST",
  reference: string,
  actor: string | null,
) {
  if (b.status === "PAID") {
    if (b.payment_provider === provider && b.payment_reference === reference) return { paid: true };
    throw new Error("INVOICE_ALREADY_PAID");
  }
  if (
    b.status !== "OPEN" ||
    s.status !== "PAST_DUE" ||
    s.tenant_status === "DELETED" ||
    s.first_cycle === null ||
    b.period_start.getTime() !== s.current_period_end.getTime()
  )
    throw new Error("INVOICE_NOT_PAYABLE");
  if (provider === "MANUAL" && b.checkout_state !== "NONE")
    throw new Error("CHECKOUT_RECONCILIATION_REQUIRED");
  await c.query(
    "INSERT INTO public.saas_billing_receipts(invoice_id,provider,reference) VALUES($1,$2,$3)",
    [b.invoice_id, provider, reference],
  );
  await c.query(
    "UPDATE public.saas_billing_cycles SET payment_provider=$2,payment_reference=$3 WHERE id=$1",
    [b.id, provider, reference],
  );
  await c.query("UPDATE public.saas_invoices SET status='PAID',paid_at=now() WHERE id=$1", [
    b.invoice_id,
  ]);
  const recurring = calculateCycleQuote(s.price_cents, s.billing_cycle).billedTotalCents;
  await c.query(
    `UPDATE public.saas_subscriptions SET status='ACTIVE',current_period_start=$2,current_period_end=$3,
     effective_price_cents=$4,updated_at=now() WHERE id=$1`,
    [s.id, b.period_start, b.period_end, recurring],
  );
  if (s.suspended_by_billing && s.tenant_status === "SUSPENDED")
    await c.query("UPDATE public.tenants SET status='ACTIVE',updated_at=now() WHERE id=$1", [
      s.tenant_id,
    ]);
  await c.query(
    "UPDATE public.saas_billing_accounts SET first_cycle=false,suspended_by_billing=false WHERE subscription_id=$1",
    [s.id],
  );
  await audit(c, s, "SAAS_CYCLE_SETTLED", actor, {
    invoiceId: b.invoice_id,
    provider,
    amountCents: b.amount_cents,
  });
  return { paid: true };
}
export async function processBillingTenant(tenantId: string, now = new Date()) {
  return tx(async (c) => {
    const s = await contract(c, tenantId);
    if (
      s.first_cycle === null ||
      s.tenant_status === "DELETED" ||
      (s.tenant_status === "SUSPENDED" && !s.suspended_by_billing) ||
      !["TRIALING", "ACTIVE", "PAST_DUE"].includes(s.status) ||
      s.current_period_end > now
    )
      return { skipped: true };
    let b = await currentCycle(c, s);
    if (!b) {
      if (s.status === "PAST_DUE") throw new Error("PAST_DUE_WITHOUT_CYCLE");
      const amount = invoiceAmount(
        s.first_cycle,
        s.effective_price_cents,
        calculateCycleQuote(s.price_cents, s.billing_cycle).billedTotalCents,
      );
      const invoiceId = randomUUID(),
        end = nextPeriod(s.current_period_end, s.billing_cycle);
      await c.query(
        `INSERT INTO public.saas_invoices(id,tenant_id,subscription_id,invoice_number,amount_cents,currency,status,period_label)
        VALUES($1,$2,$3,$4,$5,$6,'OPEN',$7)`,
        [
          invoiceId,
          s.tenant_id,
          s.id,
          "S-" + invoiceId,
          amount,
          s.currency,
          s.current_period_end.toISOString().slice(0, 10) + " / " + end.toISOString().slice(0, 10),
        ],
      );
      await c.query(
        "INSERT INTO public.saas_billing_cycles(subscription_id,invoice_id,period_start,period_end) VALUES($1,$2,$3,$4)",
        [s.id, invoiceId, s.current_period_end, end],
      );
      await c.query(
        "UPDATE public.saas_subscriptions SET status='PAST_DUE',updated_at=now() WHERE id=$1",
        [s.id],
      );
      s.status = "PAST_DUE";
      b = await currentCycle(c, s);
      await audit(c, s, "SAAS_CYCLE_ISSUED", null, { invoiceId, amountCents: amount });
    }
    if (!b || b.status !== "OPEN") throw new Error("INVALID_OPEN_CYCLE");
    if (b.amount_cents === 0) return settle(c, s, b, "FREE", b.id, null);
    if (s.tenant_status === "ACTIVE" && graceExpired(s.current_period_end, now)) {
      await c.query("UPDATE public.tenants SET status='SUSPENDED',updated_at=now() WHERE id=$1", [
        tenantId,
      ]);
      await c.query(
        `WITH revoked AS (UPDATE public.user_sessions SET revoked_at=now() WHERE revoked_at IS NULL
        AND user_id IN (SELECT id FROM public.users WHERE tenant_id=$1) RETURNING jti,user_id,expires_at)
        INSERT INTO public.revoked_sessions(jti,user_id,expires_at) SELECT jti,user_id,expires_at FROM revoked ON CONFLICT DO NOTHING`,
        [tenantId],
      );
      await c.query(
        "UPDATE public.saas_billing_accounts SET suspended_by_billing=true WHERE subscription_id=$1",
        [s.id],
      );
      await audit(c, s, "SAAS_BILLING_SUSPENDED", null, { invoiceId: b.invoice_id });
      return { suspended: true };
    }
    return { invoiceId: b.invoice_id };
  });
}
export async function runSaasBilling() {
  const { rows } = await pool.query<{
    tenant_id: string;
  }>(`SELECT s.tenant_id FROM public.saas_subscriptions s
    JOIN public.saas_billing_accounts a ON a.subscription_id=s.id JOIN public.tenants t ON t.id=s.tenant_id
    WHERE t.status='ACTIVE' AND ((s.status IN ('ACTIVE','TRIALING') AND s.current_period_end<=now())
    OR (s.status='PAST_DUE' AND s.current_period_end<=now()-interval '3 days'))
    ORDER BY s.current_period_end LIMIT 50`);
  let failed = 0;
  for (const row of rows) {
    try {
      await processBillingTenant(row.tenant_id);
    } catch {
      failed++;
    }
  }
  return { checked: rows.length, failed };
}
export async function reconcileInvoice(
  invoiceId: string,
  reference: string,
  amountCents: number,
  currency: string,
  actor: string,
) {
  return tx(async (c) => {
    const { rows } = await c.query("SELECT tenant_id FROM public.saas_invoices WHERE id=$1", [
      invoiceId,
    ]);
    if (!rows[0]) throw new Error("INVOICE_NOT_FOUND");
    const s = await contract(c, rows[0].tenant_id);
    if ((await c.query("SELECT 1 FROM public.saas_stripe_contracts WHERE subscription_id=$1",[s.id])).rowCount) throw new Error("STRIPE_MANAGED_SUBSCRIPTION");
    const {
      rows: [b],
    } = await c.query<CycleRow>(
      `SELECT b.*,i.amount_cents,i.currency,i.status FROM public.saas_billing_cycles b
      JOIN public.saas_invoices i ON i.id=b.invoice_id WHERE b.invoice_id=$1 AND b.subscription_id=$2 FOR UPDATE OF b,i`,
      [invoiceId, s.id],
    );
    if (b) {
      if (b.amount_cents <= 0 || b.amount_cents !== amountCents || b.currency !== currency)
        throw new Error("PAYMENT_MISMATCH");
      return settle(c, s, b, "MANUAL", reference, actor);
    }
    // Legacy invoices can be reconciled without inventing paid coverage dates.
    const {
      rows: [legacy],
    } = await c.query(
      "SELECT status,amount_cents,currency FROM public.saas_invoices WHERE id=$1 AND tenant_id=$2 FOR UPDATE",
      [invoiceId, s.tenant_id],
    );
    if (!legacy || legacy.amount_cents !== amountCents || legacy.currency !== currency)
      throw new Error("PAYMENT_MISMATCH");
    if (legacy.status === "PAID") {
      const {
        rows: [receipt],
      } = await c.query(
        "SELECT provider,reference FROM public.saas_billing_receipts WHERE invoice_id=$1",
        [invoiceId],
      );
      if (receipt?.provider === "MANUAL" && receipt.reference === reference) return { paid: true };
      throw new Error("INVOICE_ALREADY_PAID");
    }
    if (legacy.status !== "OPEN" || s.first_cycle !== null) throw new Error("INVOICE_NOT_PAYABLE");
    await c.query(
      "INSERT INTO public.saas_billing_receipts(invoice_id,provider,reference) VALUES($1,'MANUAL',$2)",
      [invoiceId, reference],
    );
    await c.query("UPDATE public.saas_invoices SET status='PAID',paid_at=now() WHERE id=$1", [
      invoiceId,
    ]);
    await audit(c, s, "SAAS_LEGACY_INVOICE_RECONCILED", actor, { invoiceId, amountCents });
    return { paid: true };
  });
}

// Test-mode hosted Checkout; intentionally cannot operate on a remote DB or in production.
function stripeTestKey() {
  const key = process.env.SAAS_STRIPE_TEST_SECRET_KEY;
  const dbUrl = process.env.DATABASE_URL;
  if (
    process.env.NODE_ENV === "production" ||
    process.env.SAAS_STRIPE_TEST_ENABLED !== "true" ||
    !key?.startsWith("sk_test_") ||
    !dbUrl ||
    !["localhost", "127.0.0.1", "[::1]"].includes(new URL(dbUrl).hostname)
  )
    throw new Error("STRIPE_TEST_DISABLED");
  return key;
}
export async function createTestCheckout(invoiceId: string, actor: string) {
  const key = stripeTestKey();
  const origin = new URL(process.env.SAAS_STRIPE_TEST_RETURN_URL ?? "http://localhost:3000");
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname) ||
    origin.username ||
    origin.password
  )
    throw new Error("INVALID_TEST_RETURN_URL");
  const b = await tx(async (c) => {
    const {
      rows: [i],
    } = await c.query("SELECT tenant_id FROM public.saas_invoices WHERE id=$1", [invoiceId]);
    if (!i) throw new Error("INVOICE_NOT_FOUND");
    const s = await contract(c, i.tenant_id);
    const b = await currentCycle(c, s);
    if (
      !b ||
      b.invoice_id !== invoiceId ||
      b.status !== "OPEN" ||
      b.amount_cents <= 0 ||
      s.status !== "PAST_DUE" ||
      s.tenant_status === "DELETED"
    )
      throw new Error("INVOICE_NOT_PAYABLE");
    if (b.checkout_state !== "NONE") throw new Error("CHECKOUT_RECONCILIATION_REQUIRED");
    await c.query("UPDATE public.saas_billing_cycles SET checkout_state='CREATING' WHERE id=$1", [
      b.id,
    ]);
    await audit(c, s, "SAAS_TEST_CHECKOUT_CLAIMED", actor, { invoiceId });
    return b;
  });
  // A timeout is ambiguous; retain CREATING, never automatically create another session.
  const form = new URLSearchParams({
    mode: "payment",
    "payment_method_types[0]": "card",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": b.currency.toLowerCase(),
    "line_items[0][price_data][unit_amount]": String(b.amount_cents),
    "line_items[0][price_data][product_data][name]": "BARBERTHEUS SaaS (TEST)",
    "metadata[billing_cycle_id]": b.id,
    success_url: new URL("/dashboard/admin", origin).href,
    cancel_url: new URL("/dashboard/admin", origin).href,
  });
  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/x-www-form-urlencoded",
      "Idempotency-Key": "barber-saas-test-" + b.id,
    },
    body: form,
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("CHECKOUT_RECONCILIATION_REQUIRED");
  const session = await response.json();
  const url = new URL(session.url);
  if (
    typeof session.id !== "string" ||
    !session.id.startsWith("cs_test_") ||
    session.livemode !== false ||
    url.protocol !== "https:" ||
    url.hostname !== "checkout.stripe.com" ||
    url.username ||
    url.password
  )
    throw new Error("INVALID_CHECKOUT_RESPONSE");
  const stored = await pool.query(
    "UPDATE public.saas_billing_cycles SET checkout_state='READY',checkout_session_id=$2,checkout_url=$3 WHERE id=$1 AND checkout_state='CREATING'",
    [b.id, session.id, url.href],
  );
  if (stored.rowCount !== 1) throw new Error("CHECKOUT_RECONCILIATION_REQUIRED");
  return { url: url.href };
}

export async function acceptTestCheckout(sessionId: string) {
  const key = stripeTestKey();
  if (!/^cs_test_[A-Za-z0-9_]+$/.test(sessionId)) throw new Error("INVALID_SESSION");
  // Re-read from Vorantheus' dedicated test account rather than trusting event metadata.
  const response = await fetch(
    "https://api.stripe.com/v1/checkout/sessions/" + encodeURIComponent(sessionId),
    { headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(10000) },
  );
  if (!response.ok) throw new Error("STRIPE_LOOKUP_FAILED");
  const session = await response.json();
  if (
    session.id !== sessionId ||
    session.livemode !== false ||
    session.mode !== "payment" ||
    session.payment_status !== "paid" ||
    session.status !== "complete" ||
    typeof session.payment_intent !== "string" ||
    !session.payment_intent.startsWith("pi_")
  )
    throw new Error("PAYMENT_NOT_CONFIRMED");
  return tx(async (c) => {
    const {
      rows: [i],
    } = await c.query(
      `SELECT i.tenant_id FROM public.saas_billing_cycles b JOIN public.saas_invoices i ON i.id=b.invoice_id
      WHERE b.checkout_session_id=$1`,
      [sessionId],
    );
    if (!i) throw new Error("CHECKOUT_NOT_REGISTERED");
    const s = await contract(c, i.tenant_id);
    const {
      rows: [b],
    } = await c.query<CycleRow>(
      `SELECT b.*,i.amount_cents,i.currency,i.status FROM public.saas_billing_cycles b JOIN public.saas_invoices i ON i.id=b.invoice_id
      WHERE b.checkout_session_id=$1 AND b.subscription_id=$2 FOR UPDATE OF b,i`,
      [sessionId, s.id],
    );
    if (
      !b ||
      b.checkout_state !== "READY" ||
      session.metadata?.billing_cycle_id !== b.id ||
      session.amount_total !== b.amount_cents ||
      session.currency !== b.currency.toLowerCase()
    )
      throw new Error("PAYMENT_MISMATCH");
    return settle(c, s, b, "STRIPE_TEST", session.payment_intent, null);
  });
}
