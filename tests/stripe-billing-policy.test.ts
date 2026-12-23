import { describe, expect, it } from "vitest";
import {
  eligibleTrial,
  invoiceMatches,
  isIsolatedBillingDb,
  safeStripeUrl,
  stripeBillingEnabled,
  validPeriod,
} from "@/modules/billing/stripe-policy";
const env = {
  NODE_ENV: "development",
  SAAS_STRIPE_BILLING_TEST_ENABLED: "true",
  SAAS_STRIPE_BILLING_TEST_KEY: "sk_test_fixture",
  SAAS_STRIPE_BILLING_WEBHOOK_SECRET: "whsec_fixture",
  DATABASE_URL: "postgresql://localhost/barber_billing_test_fixture",
};
describe("F02.11 isolated Stripe Billing policy", () => {
  it("only enables Stripe test on an explicitly named local test database", () => {
    expect(stripeBillingEnabled(env)).toBe(true);
    expect(stripeBillingEnabled({ ...env, NODE_ENV: "production" })).toBe(false);
    expect(stripeBillingEnabled({ ...env, SAAS_STRIPE_BILLING_TEST_KEY: "sk_live_fixture" })).toBe(
      false,
    );
    expect(stripeBillingEnabled({ ...env, SAAS_STRIPE_BILLING_TEST_ENABLED: "false" })).toBe(false);
    for (const url of [
      "postgresql://localhost/barber",
      "postgresql://example.com/barber_billing_test_fixture",
      "postgresql://localhost/barber_billing_test_fixture?host=remote",
      "postgresql://localhost.evil.test/barber_billing_test_fixture",
    ])
      expect(isIsolatedBillingDb(url)).toBe(false);
  });
  it("rejects deployment flags, unrecognized runtime and reused billing secrets", () => {
    for (const override of [
      { VERCEL: "1" },
      { VERCEL_ENV: "preview" },
      { VERCEL_TARGET_ENV: "production" },
      { NODE_ENV: undefined },
      { NODE_ENV: "staging" },
      { STRIPE_SECRET_KEY: env.SAAS_STRIPE_BILLING_TEST_KEY },
      { SAAS_STRIPE_TEST_SECRET_KEY: env.SAAS_STRIPE_BILLING_TEST_KEY },
      {
        SAAS_STRIPE_BILLING_WEBHOOK_SECRET: "whsec_fixture",
        STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_fixture",
      },
      {
        SAAS_STRIPE_BILLING_WEBHOOK_SECRET: "whsec_fixture",
        STRIPE_WEBHOOK_SECRET: "whsec_fixture",
      },
      {
        SAAS_STRIPE_BILLING_WEBHOOK_SECRET: "whsec_fixture",
        SAAS_STRIPE_TEST_WEBHOOK_SECRET: "whsec_fixture",
      },
    ])
      expect(stripeBillingEnabled({ ...env, ...override })).toBe(false);
  });
  it("rejects missing or malformed credentials", () => {
    for (const secret of [undefined, "", "whsec_", "invalid"])
      expect(stripeBillingEnabled({ ...env, SAAS_STRIPE_BILLING_WEBHOOK_SECRET: secret })).toBe(false);
    expect(stripeBillingEnabled({ ...env, SAAS_STRIPE_BILLING_TEST_KEY: "sk_test_" })).toBe(false);
  });
  it("does not shorten the trial or attempt an incompatible near-expiration Checkout", () => {
    const now = new Date("2026-12-21T12:00:00Z");
    expect(eligibleTrial(new Date("2026-12-23T12:00:00Z"), now)).toBe(false);
    expect(eligibleTrial(new Date("2026-12-23T13:00:00Z"), now)).toBe(true);
  });
  it("rejects mismatched amount, currency and out-of-band paid invoices", () => {
    const input = {
      amount: 49900,
      expectedAmount: 49900,
      currency: "mxn",
      expectedCurrency: "MXN",
      due: 49900,
      paid: 49900,
      paidStatus: true,
      intent: "pi_fixture",
    };
    expect(invoiceMatches(input)).toBe(true);
    expect(invoiceMatches({ ...input, paid: -1, paidStatus: false })).toBe(false);
    expect(invoiceMatches({ ...input, paid: 49901, paidStatus: false })).toBe(false);
    expect(invoiceMatches({ ...input, paid: 1.5, paidStatus: false })).toBe(false);
    expect(invoiceMatches({ ...input, intent: null })).toBe(false);
    expect(invoiceMatches({ ...input, paid: 24900 })).toBe(false);
    expect(invoiceMatches({ ...input, currency: "usd" })).toBe(false);
    expect(invoiceMatches({ ...input, amount: 50000 })).toBe(false);
    expect(invoiceMatches({ ...input, paidStatus: false, paid: 0, intent: null })).toBe(true);
  });
  it("allows only exact trusted hosted payment domains", () => {
    expect(safeStripeUrl("https://checkout.stripe.com/c/pay", "checkout.stripe.com")).toBe(
      "https://checkout.stripe.com/c/pay",
    );
    for (const url of [
      "https://checkout.stripe.com.evil.test",
      "http://checkout.stripe.com",
      "https://test@checkout.stripe.com",
      "https://checkout.stripe.com:8443",
    ])
      expect(() => safeStripeUrl(url, "checkout.stripe.com")).toThrow();
  });
  it("rejects reversed, empty, or non-integer coverage periods", () => {
    expect(validPeriod(100, 200).end.getTime()).toBe(200000);
    expect(() => validPeriod(200, 100)).toThrow();
    expect(() => validPeriod(1.5, 200)).toThrow();
  });
});
