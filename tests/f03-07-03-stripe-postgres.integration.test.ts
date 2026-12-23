import { createHmac, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pool } from "@/db";
import { POST as webhook } from "@/app/api/webhooks/stripe-billing/route";
import {
  createBillingPortal,
  handleStripeBillingEvent,
  ownerBillingOverview,
  requestStripeTestRefund,
  startStripeBilling,
} from "@/modules/billing/stripe-billing";
import { isIsolatedBillingDb } from "@/modules/billing/stripe-policy";

const enabled = process.env.STRIPE_BILLING_DB_INTEGRATION === "true";
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
describe.skipIf(!enabled)("F03.07.03 PostgreSQL + simulated Stripe TEST (no network)", () => {
  it("persists consent, signed events, failed payment, retry, refund, cancellation and tenant isolation", async () => {
    if (
      process.env.STRIPE_BILLING_DB_CONFIRM !== "DISPOSABLE_LOCAL_DATABASE" ||
      !isIsolatedBillingDb(process.env.DATABASE_URL)
    )
      throw new Error("ISOLATED_DATABASE_REQUIRED");
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("SAAS_STRIPE_BILLING_TEST_ENABLED", "true");
    vi.stubEnv("SAAS_STRIPE_BILLING_TEST_KEY", "sk_test_fixture_only");
    vi.stubEnv("SAAS_STRIPE_BILLING_WEBHOOK_SECRET", "whsec_fixture_only");
    vi.stubEnv("SAAS_STRIPE_BILLING_PORTAL_CONFIG", "bpc_fixture");
    vi.stubEnv("SAAS_STRIPE_BILLING_RETURN_URL", "http://127.0.0.1:3000");
    vi.stubEnv("PAYMENTS_MODE", "sandbox");
    const tenant = randomUUID(),
      other = randomUUID(),
      actor = randomUUID(),
      subId = randomUUID();
    const {
      rows: [plan],
    } = await pool.query("SELECT id,price_cents FROM saas_plans WHERE code='starter'");
    const amount = plan.price_cents;
    const trialStart = Math.floor(Date.now() / 1000) + 7 * 86400;
    const trial = new Date(trialStart * 1000),
      end = trialStart + 30 * 86400;
    await pool.query(
      "INSERT INTO tenants(id,slug,name,plan_id) VALUES($1,$2,'Billing test',$5),($3,$4,'Unrelated test',$5)",
      [tenant, "billing-" + tenant, other, "billing-" + other, plan.id],
    );
    await pool.query(
      "INSERT INTO users(id,tenant_id,email,password_hash,full_name,role) VALUES($1,$2,$3,'synthetic-not-login','Fixture','OWNER')",
      [actor, tenant, actor + "@example.invalid"],
    );
    await pool.query(
      "INSERT INTO saas_subscriptions(id,tenant_id,plan_id,status,current_period_end,trial_ends_at,effective_price_cents,billing_cycle) VALUES($1,$2,$3,'TRIALING',$4,$4,$5,'MONTHLY')",
      [subId, tenant, plan.id, trial, amount],
    );
    let consent = "",
      refundId = "",
      checkoutCalls = 0,
      refundCalls = 0;
    const sub = {
      id: "sub_fixture",
      livemode: false,
      customer: "cus_fixture",
      status: "trialing",
      trial_end: trialStart,
      metadata: { billing_consent_id: "" },
      collection_method: "charge_automatically",
      items: {
        has_more: false,
        data: [
          {
            quantity: 1,
            price: {
              id: "price_fixture",
              unit_amount: amount,
              currency: "mxn",
              recurring: { interval: "month", interval_count: 1 },
            },
          },
        ],
      },
      cancel_at_period_end: false,
    };
    const invoice = {
      id: "in_fixture",
      livemode: false,
      subscription: sub.id,
      customer: sub.customer,
      collection_method: "charge_automatically",
      total: amount,
      amount_due: amount,
      amount_paid: 0,
      currency: "mxn",
      status: "open",
      payment_intent: null as string | null,
      lines: {
        has_more: false,
        data: [
          {
            type: "subscription",
            proration: false,
            quantity: 1,
            price: { id: "price_fixture" },
            period: { start: trialStart, end },
          },
        ],
      },
    };
    const pi = {
      id: "pi_fixture",
      livemode: false,
      status: "succeeded",
      amount_received: amount,
      currency: "mxn",
      customer: sub.customer,
      latest_charge: "ch_fixture",
    };
    const charge = {
      id: "ch_fixture",
      livemode: false,
      payment_intent: pi.id,
      customer: sub.customer,
      currency: "mxn",
      amount,
      amount_refunded: 0,
    };
    const config = {
      id: "bpc_fixture",
      livemode: false,
      active: true,
      features: {
        subscription_update: { enabled: false },
        subscription_cancel: { enabled: true, mode: "at_period_end" },
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true },
      },
      login_page: { enabled: false },
    };
    const fetchStub = vi.fn(async (raw: string, init?: RequestInit) => {
      const url = new URL(raw);
      expect(url.origin).toBe("https://api.stripe.com");
      expect(init?.redirect).toBe("error");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer sk_test_fixture_only");
      const body = init?.body as URLSearchParams;
      switch (url.pathname) {
        case "/v1/checkout/sessions":
          checkoutCalls++;
          expect(body.get("mode")).toBe("subscription");
          consent = body.get("metadata[billing_consent_id]")!;
          sub.metadata.billing_consent_id = consent;
          expect(headers.get("idempotency-key")).toBe("barber-billing-" + consent);
          // Check the real committed reservation before the simulated provider accepts.
          expect(
            (
              await pool.query("SELECT state FROM saas_stripe_contracts WHERE subscription_id=$1", [
                subId,
              ])
            ).rows[0].state,
          ).toBe("CREATING");
          return Response.json({
            id: "cs_test_fixture",
            livemode: false,
            url: "https://checkout.stripe.com/c/pay",
          });
        case "/v1/checkout/sessions/cs_test_fixture":
          return Response.json({
            id: "cs_test_fixture",
            livemode: false,
            status: "complete",
            mode: "subscription",
            metadata: { billing_consent_id: consent },
            subscription: sub.id,
            customer: sub.customer,
          });
        case "/v1/subscriptions/sub_fixture":
          return Response.json(sub);
        case "/v1/invoices/in_fixture":
          return Response.json(invoice);
        case "/v1/payment_intents/pi_fixture":
          return Response.json(pi);
        case "/v1/charges/ch_fixture":
          return Response.json(charge);
        case "/v1/billing_portal/configurations/bpc_fixture":
          return Response.json(config);
        case "/v1/billing_portal/sessions":
          expect(body.get("customer")).toBe(sub.customer);
          return Response.json({
            id: "bps_fixture",
            livemode: false,
            url: "https://billing.stripe.com/p/session",
          });
        case "/v1/refunds":
          refundCalls++;
          refundId = body.get("metadata[barber_refund_id]")!;
          expect(headers.get("idempotency-key")).toBe("barber-refund-" + refundId);
          return Response.json({
            id: "re_fixture",
            livemode: false,
            payment_intent: pi.id,
            amount,
            status: "succeeded",
          });
        case "/v1/refunds/re_fixture":
          return Response.json({
            id: "re_fixture",
            livemode: false,
            charge: charge.id,
            amount,
            status: "succeeded",
            metadata: { barber_refund_id: refundId },
          });
        default:
          throw new Error("UNEXPECTED_SIMULATED_PROVIDER_REQUEST");
      }
    });
    vi.stubGlobal("fetch", fetchStub);
    const state = async () =>
      (
        await pool.query("SELECT status,current_period_end FROM saas_subscriptions WHERE id=$1", [
          subId,
        ])
      ).rows[0];
    const count = async (
      table:
        | "saas_stripe_events"
        | "saas_stripe_invoices"
        | "saas_billing_notices"
        | "saas_stripe_refunds",
    ) =>
      Number(
        (
          await pool.query(
            table === "saas_stripe_refunds"
              ? "SELECT count(*) FROM saas_stripe_refunds WHERE stripe_invoice_id='in_fixture'"
              : "SELECT count(*) FROM " + table + " WHERE subscription_id=$1",
            table === "saas_stripe_refunds" ? [] : [subId],
          )
        ).rows[0].count,
      );
    let created = Math.floor(Date.now() / 1000);
    const event = (type: string, id: string, object: string) => ({
      id: "evt_" + id,
      type,
      created: ++created,
      object: { id: object },
    });
    const send = async (
      e: ReturnType<typeof event>,
      flags: Record<string, unknown> = {},
      valid = true,
    ) => {
      const raw = JSON.stringify({
        id: e.id,
        type: e.type,
        created: e.created,
        livemode: false,
        data: { object: e.object },
        ...flags,
      });
      const t = Math.floor(Date.now() / 1000);
      const sig = createHmac("sha256", valid ? "whsec_fixture_only" : "incorrect")
        .update(t + "." + raw)
        .digest("hex");
      return webhook(
        new Request("http://localhost/api/webhooks/stripe-billing", {
          method: "POST",
          body: raw,
          headers: { "stripe-signature": "t=" + t + ",v1=" + sig },
        }),
      );
    };
    await expect(startStripeBilling(tenant, actor, amount + 1, "MONTHLY")).rejects.toThrow(
      "QUOTE_CHANGED",
    );
    expect(checkoutCalls).toBe(0);
    await startStripeBilling(tenant, actor, amount, "MONTHLY");
    await startStripeBilling(tenant, actor, amount, "MONTHLY");
    expect(checkoutCalls).toBe(1);
    const link = event("checkout.session.completed", "link", "cs_test_fixture");
    expect((await send(link, {}, false)).status).toBe(401);
    expect(await (await send(link, { livemode: true })).json()).toEqual({ ignored: true });
    expect(await (await send(link, { account: "acct_other" })).json()).toEqual({ ignored: true });
    expect(await count("saas_stripe_events")).toBe(0);
    expect(await (await send(link)).json()).toEqual({ linked: true });
    expect((await state()).status).toBe("TRIALING");
    expect((await state()).current_period_end).toEqual(trial);
    expect((await ownerBillingOverview(other)).subscription).toBeNull();
    await expect(createBillingPortal(other)).rejects.toThrow("STRIPE_CONTRACT_NOT_LINKED");
    config.features.subscription_update.enabled = true;
    await expect(createBillingPortal(tenant)).rejects.toThrow("UNSAFE_PORTAL_CONFIG");
    config.features.subscription_update.enabled = false;
    expect((await createBillingPortal(tenant)).url).toContain("billing.stripe.com");
    // Authentic zero-value trial invoice does not grant paid coverage; inconsistent amount rejected.
    Object.assign(invoice, { total: 0, amount_due: 0, amount_paid: 1, status: "paid" });
    await expect(
      handleStripeBillingEvent(event("invoice.paid", "zero_bad", invoice.id)),
    ).rejects.toThrow("INVOICE_AMOUNT_REVIEW_REQUIRED");
    Object.assign(invoice, { amount_paid: 0 });
    expect(await handleStripeBillingEvent(event("invoice.paid", "zero", invoice.id))).toEqual({
      trialInvoice: true,
    });
    expect(await count("saas_stripe_invoices")).toBe(0);
    expect((await state()).current_period_end).toEqual(trial);
    Object.assign(invoice, { total: amount, amount_due: amount, status: "open" });
    sub.status = "past_due";
    const fail = event("invoice.payment_failed", "failed", invoice.id);
    expect((await send(fail)).status).toBe(200);
    expect((await state()).status).toBe("PAST_DUE");
    expect(await count("saas_billing_notices")).toBe(1);
    expect(await count("saas_stripe_invoices")).toBe(1);
    Object.assign(invoice, { status: "paid", amount_paid: amount, payment_intent: pi.id });
    sub.status = "active";
    invoice.customer = "cus_wrong";
    const before = await count("saas_stripe_events");
    await expect(
      handleStripeBillingEvent(event("invoice.paid", "wrong", invoice.id)),
    ).rejects.toThrow("INVOICE_MISMATCH");
    expect(await count("saas_stripe_events")).toBe(before);
    invoice.customer = sub.customer;
    const paid = event("invoice.paid", "paid", invoice.id);
    const results = await Promise.all([send(paid), send(paid)]);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await count("saas_stripe_events")).toBe(before + 1);
    expect((await state()).status).toBe("ACTIVE");
    expect((await state()).current_period_end).toEqual(new Date(end * 1000));
    const {
      rows: [local],
    } = await pool.query(
      "SELECT i.id,i.status,i.amount_cents,(SELECT count(*) FROM saas_billing_receipts WHERE invoice_id=i.id) receipts FROM saas_invoices i WHERE subscription_id=$1",
      [subId],
    );
    expect(local).toMatchObject({ status: "PAID", amount_cents: amount, receipts: "1" });
    charge.customer = "cus_wrong";
    await expect(requestStripeTestRefund(local.id, actor, amount)).rejects.toThrow(
      "REFUND_REVIEW_REQUIRED",
    );
    expect(refundCalls).toBe(0);
    charge.customer = sub.customer;
    await requestStripeTestRefund(local.id, actor, amount);
    await expect(requestStripeTestRefund(local.id, actor, amount)).rejects.toThrow(
      "REFUND_ALREADY_CLAIMED",
    );
    expect(refundCalls).toBe(1);
    charge.amount_refunded = amount;
    const refund = event("refund.updated", "refund", "re_fixture");
    expect((await send(refund)).status).toBe(200);
    expect(await (await send(refund)).json()).toEqual({ duplicate: true });
    expect(await count("saas_stripe_refunds")).toBe(1);
    expect((await ownerBillingOverview(tenant)).invoices[0].refunded_cents).toBe(amount);
    expect((await state()).status).toBe("ACTIVE");
    sub.status = "canceled";
    expect((await send(event("customer.subscription.deleted", "cancel", sub.id))).status).toBe(200);
    expect((await state()).status).toBe("CANCELLED");
    expect((await send(event("invoice.paid", "late", invoice.id))).status).toBe(200);
    expect((await state()).status).toBe("CANCELLED");
    expect((await state()).current_period_end).toEqual(new Date(end * 1000));
    expect((await ownerBillingOverview(other)).invoices).toEqual([]);
  }, 60000);
});
