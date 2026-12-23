import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  connect: vi.fn(),
  client: vi.fn(),
  release: vi.fn(),
}));
vi.mock("@/db", () => ({ pool: { query: mocks.query, connect: mocks.connect } }));
import {
  startStripeBilling,
  handleStripeBillingEvent,
  requestStripeTestRefund,
} from "@/modules/billing/stripe-billing";
const consent = "00000000-0000-4000-8000-000000000001",
  subId = "00000000-0000-4000-8000-000000000002",
  tenant = "00000000-0000-4000-8000-000000000003";
const trial = new Date(Math.floor((Date.now() + 7 * 86400000) / 1000) * 1000);
const periodStart = Math.floor(trial.getTime() / 1000),
  periodEnd = periodStart + 30 * 86400;
let contract: Record<string, unknown>,
  provider: Record<string, unknown>,
  invoice: Record<string, unknown>,
  local: Record<string, unknown> | null,
  eventIds: Set<string>,
  pending: string[],
  refundClaimed: boolean,
  replyFailure: boolean;
const response = (rows: unknown[] = []) => ({ rows, rowCount: rows.length });
const writes = (fragment: string) =>
  mocks.client.mock.calls.some(([sql]) => String(sql).includes(fragment));
let providerFetch: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("SAAS_STRIPE_BILLING_TEST_ENABLED", "true");
  vi.stubEnv("SAAS_STRIPE_BILLING_TEST_KEY", "sk_test_fixture");
  vi.stubEnv("SAAS_STRIPE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("DATABASE_URL", "postgresql://localhost/barber_billing_test_fixture");
  vi.clearAllMocks();
  contract = {
    subscription_id: subId,
    tenant_id: tenant,
    consent_id: consent,
    amount_cents: 49900,
    currency: "MXN",
    interval_months: 1,
    trial_end: trial,
    state: "LINKED",
    checkout_id: "cs_test_fixture",
    checkout_url: null,
    stripe_customer_id: "cus_fixture",
    stripe_subscription_id: "sub_fixture",
    last_event_created: "0",
  };
  provider = {
    id: "sub_fixture",
    customer: "cus_fixture",
    livemode: false,
    status: "active",
    trial_end: periodStart,
    metadata: { billing_consent_id: consent },
    collection_method: "charge_automatically",
    items: {
      has_more: false,
      data: [
        {
          quantity: 1,
          price: {
            id: "price_fixture",
            unit_amount: 49900,
            currency: "mxn",
            recurring: { interval: "month", interval_count: 1 },
          },
        },
      ],
    },
  };
  invoice = {
    id: "in_fixture",
    livemode: false,
    subscription: "sub_fixture",
    customer: "cus_fixture",
    collection_method: "charge_automatically",
    total: 49900,
    amount_due: 49900,
    amount_paid: 49900,
    currency: "mxn",
    status: "paid",
    payment_intent: "pi_fixture",
    lines: {
      has_more: false,
      data: [
        {
          type: "subscription",
          proration: false,
          quantity: 1,
          price: { id: "price_fixture" },
          period: { start: periodStart, end: periodEnd },
        },
      ],
    },
  };
  local = null;
  eventIds = new Set();
  pending = [];
  refundClaimed = false;
  replyFailure = false;
  mocks.connect.mockResolvedValue({ query: mocks.client, release: mocks.release });
  mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("SELECT 1 FROM public.saas_stripe_events"))
      return response(eventIds.has(String(params[0])) ? [{}] : []);
    if (sql.includes("SET state='READY'")) {
      contract.state = "READY";
      contract.checkout_id = params[1];
      contract.checkout_url = params[2];
      return response([{}]);
    }
    if (sql.includes("UPDATE public.saas_stripe_refunds")) return response([{}]);
    throw new Error("Unexpected pool query: " + sql);
  });
  mocks.client.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql === "BEGIN") {
      pending = [];
      return response();
    }
    if (sql === "COMMIT") {
      pending.forEach((x) => eventIds.add(x));
      pending = [];
      return response();
    }
    if (sql === "ROLLBACK") {
      pending = [];
      return response();
    }
    if (sql.includes("SELECT id FROM public.tenants")) return response([{ id: tenant }]);
    if (sql.includes("SELECT s.*,p.price_cents"))
      return response([
        {
          id: subId,
          status: "TRIALING",
          tenant_status: "ACTIVE",
          trial_ends_at: trial,
          current_period_end: trial,
          currency: "MXN",
          price_cents: 49900,
          effective_price_cents: 49900,
          billing_cycle: "MONTHLY",
        },
      ]);
    if (
      sql.includes("SELECT 1 FROM public.saas_billing_accounts") ||
      sql.includes("SELECT 1 FROM public.saas_invoices")
    )
      return response();
    if (sql.includes("SELECT * FROM public.saas_stripe_contracts"))
      return response(contract.state === "ABSENT" ? [] : [contract]);
    if (sql.includes("INSERT INTO public.saas_stripe_contracts")) {
      contract = {
        ...contract,
        state: "CREATING",
        checkout_id: null,
        checkout_url: null,
        stripe_customer_id: null,
        stripe_subscription_id: null,
      };
      return response([contract]);
    }
    if (sql.includes("SELECT b.*,s.tenant_id FROM public.saas_stripe_contracts"))
      return response([contract]);
    if (sql.includes("INSERT INTO public.saas_stripe_events")) {
      const id = String(params[0]);
      if (eventIds.has(id)) return response();
      pending.push(id);
      return response([{ event_id: id }]);
    }
    if (sql.includes("SET state='LINKED'")) {
      contract.state = "LINKED";
      contract.stripe_subscription_id = params[1];
      contract.stripe_customer_id = params[2];
      contract.checkout_id = params[3];
      return response([{}]);
    }
    if (sql.includes("SELECT * FROM public.saas_stripe_invoices"))
      return response(local ? [local] : []);
    if (sql.includes("INSERT INTO public.saas_stripe_invoices")) {
      local = {
        stripe_invoice_id: params[0],
        subscription_id: params[1],
        invoice_id: params[2],
        period_start: params[3],
        period_end: params[4],
        payment_intent_id: null,
      };
      return response([local]);
    }
    if (sql.includes("SET payment_intent_id=")) {
      if (local) local.payment_intent_id = params[1];
      return response([{}]);
    }
    if (sql.includes("SELECT i.*,b.consent_id,s.tenant_id"))
      return response([
        {
          stripe_invoice_id: "in_fixture",
          consent_id: consent,
          tenant_id: tenant,
          payment_intent_id: "pi_fixture",
          refunded_cents: 0,
          amount_cents: 49900,
          invoice_status: "PAID",
        },
      ]);
    if (sql.includes("SELECT refunded_cents FROM public.saas_stripe_invoices"))
      return response([{ refunded_cents: 0 }]);
    if (sql.includes("INSERT INTO public.saas_stripe_refunds")) {
      if (refundClaimed) return response();
      refundClaimed = true;
      return response([{ id: "refundfixture" }]);
    }
    if (/^(INSERT|UPDATE)/.test(sql.trim())) return response([{}]);
    throw new Error("Unexpected client query: " + sql);
  });
  providerFetch = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/checkout/sessions") && init?.method === "POST") {
      if (replyFailure) throw new Error("simulated network timeout");
      return Response.json({
        id: "cs_test_fixture",
        livemode: false,
        url: "https://checkout.stripe.com/c/pay",
      });
    }
    if (path.endsWith("cs_test_fixture"))
      return Response.json({
        id: "cs_test_fixture",
        livemode: false,
        status: "complete",
        mode: "subscription",
        metadata: { billing_consent_id: consent },
        subscription: "sub_fixture",
        customer: "cus_fixture",
      });
    if (path.endsWith("sub_fixture")) return Response.json(provider);
    if (path.endsWith("in_fixture")) return Response.json(invoice);
    if (path.endsWith("pi_fixture"))
      return Response.json({
        id: "pi_fixture",
        livemode: false,
        status: "succeeded",
        amount_received: 49900,
        currency: "mxn",
        customer: "cus_fixture",
        latest_charge: "ch_fixture",
      });
    if (path.endsWith("ch_fixture"))
      return Response.json({
        id: "ch_fixture",
        livemode: false,
        payment_intent: "pi_fixture",
        customer: "cus_fixture",
        currency: "mxn",
        amount: 49900,
        amount_refunded: 0,
      });
    if (path.endsWith("/refunds"))
      return Response.json({
        id: "re_fixture",
        livemode: false,
        payment_intent: "pi_fixture",
        amount: 49900,
        status: "succeeded",
      });
    throw new Error("Unexpected Stripe endpoint " + path);
  });
  vi.stubGlobal("fetch", providerFetch);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
const evt = (type: string, id = "evt_fixture", object = "in_fixture") => ({
  type,
  id,
  created: 100,
  object: { id: object },
});
describe("F02.12 simulated Stripe service flows — no real DB or network", () => {
  it("reserves one subscription, captures consent, and reuses the hosted Checkout", async () => {
    contract.state = "ABSENT";
    const result = await startStripeBilling(tenant, "actor", 49900, "MONTHLY");
    expect(result.url).toContain("checkout.stripe.com");
    const [, init] = providerFetch.mock.calls[0];
    expect(init.headers["Idempotency-Key"]).toContain(consent);
    expect(init.body.get("mode")).toBe("subscription");
    expect(init.redirect).toBe("error");
    expect(init.body.get("subscription_data[trial_end]")).toBe(String(periodStart));
    expect(await startStripeBilling(tenant, "actor", 49900, "MONTHLY")).toEqual(result);
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });
  it("does not resend an ambiguous creation, but accepts its completed verified Checkout", async () => {
    contract.state = "ABSENT";
    replyFailure = true;
    await expect(startStripeBilling(tenant, "actor", 49900, "MONTHLY")).rejects.toThrow(
      "simulated network timeout",
    );
    await expect(startStripeBilling(tenant, "actor", 49900, "MONTHLY")).rejects.toThrow(
      "CHECKOUT_REVIEW_REQUIRED",
    );
    expect(providerFetch).toHaveBeenCalledTimes(1);
    expect(
      await handleStripeBillingEvent(
        evt("checkout.session.completed", "evt_recovered", "cs_test_fixture"),
      ),
    ).toEqual({ linked: true });
    expect(contract.state).toBe("LINKED");
    expect(contract.checkout_id).toBe("cs_test_fixture");
  });
  it("records payment and coverage, then deduplicates identical event without fetching again", async () => {
    expect(await handleStripeBillingEvent(evt("invoice.paid"))).toEqual({ ok: true });
    expect(writes("SET status='PAID'")).toBe(true);
    expect(writes("SET status='ACTIVE'")).toBe(true);
    const count = providerFetch.mock.calls.length;
    expect(await handleStripeBillingEvent(evt("invoice.paid"))).toEqual({ duplicate: true });
    expect(providerFetch).toHaveBeenCalledTimes(count);
  });
  it("records failed charge and notice without marking paid; later successful retry reconciles", async () => {
    invoice = {
      ...invoice,
      status: "open",
      amount_paid: 0,
      payment_intent: null,
      next_payment_attempt: periodStart + 86400,
    };
    provider.status = "past_due";
    await handleStripeBillingEvent(evt("invoice.payment_failed"));
    expect(writes("SET status='PAID'")).toBe(false);
    expect(writes("saas_billing_notices")).toBe(true);
    invoice = { ...invoice, status: "paid", amount_paid: 49900, payment_intent: "pi_fixture" };
    provider.status = "active";
    await handleStripeBillingEvent(evt("invoice.paid", "evt_retry"));
    expect(writes("SET status='PAID'")).toBe(true);
  });
  it("rejects wrong owner customer or amount without committing an event", async () => {
    invoice.customer = "cus_other";
    await expect(handleStripeBillingEvent(evt("invoice.paid"))).rejects.toThrow("INVOICE_MISMATCH");
    expect(eventIds.size).toBe(0);
    expect(writes("SET status='PAID'")).toBe(false);
    invoice.customer = "cus_fixture";
    invoice.total = 1;
    await expect(handleStripeBillingEvent(evt("invoice.paid"))).rejects.toThrow(
      "INVOICE_AMOUNT_REVIEW_REQUIRED",
    );
    expect(eventIds.size).toBe(0);
  });
  it("rejects a provider GET response for another object before recording an event", async () => {
    invoice.id = "in_other";
    await expect(handleStripeBillingEvent(evt("invoice.paid"))).rejects.toThrow("STRIPE_OBJECT_MISMATCH");
    expect(eventIds.size).toBe(0);
    expect(writes("SET status='PAID'")).toBe(false);
  });
  it("does not revive cancelled coverage from a delayed paid invoice", async () => {
    provider.status = "canceled";
    await handleStripeBillingEvent(evt("invoice.paid"));
    expect(writes("SET status='PAID'")).toBe(true);
    expect(writes("SET status='ACTIVE'")).toBe(false);
    expect(
      mocks.client.mock.calls.some(
        ([sql, p]) => String(sql).includes("SET status=$2") && p[1] === "CANCELLED",
      ),
    ).toBe(true);
  });
  it("prevents a duplicate refund POST", async () => {
    expect(await requestStripeTestRefund("invoice", "actor", 49900)).toEqual({
      status: "succeeded",
    });
    await expect(requestStripeTestRefund("invoice", "actor", 49900)).rejects.toThrow(
      "REFUND_ALREADY_CLAIMED",
    );
    expect(
      providerFetch.mock.calls.filter(([url]) => String(url).endsWith("/refunds")),
    ).toHaveLength(1);
  });
});
