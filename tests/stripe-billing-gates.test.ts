import { afterEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }));
vi.mock("@/db", () => ({ pool: { query: mocks.query, connect: mocks.connect } }));
import {
  startStripeBilling,
  requestStripeTestRefund,
  handleStripeBillingEvent,
  createBillingPortal,
} from "@/modules/billing/stripe-billing";
import { POST as webhook } from "@/app/api/webhooks/stripe-billing/route";
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
describe("F02.11 Stripe test boundary", () => {
  it("blocks every provider mutation before database or network access in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SAAS_STRIPE_BILLING_TEST_ENABLED", "true");
    const calls = [
      () => startStripeBilling("tenant", "actor", 49900, "MONTHLY"),
      () => requestStripeTestRefund("invoice", "actor", 49900),
      () =>
        handleStripeBillingEvent({
          id: "evt_fixture",
          type: "invoice.paid",
          created: 1,
          object: {},
        }),
      () => createBillingPortal("tenant"),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow("STRIPE_BILLING_TEST_DISABLED");
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("rejects unsigned test webhooks without reading any data", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("SAAS_STRIPE_BILLING_TEST_ENABLED", "true");
    vi.stubEnv("SAAS_STRIPE_BILLING_TEST_KEY", "sk_test_fixture");
    vi.stubEnv("DATABASE_URL", "postgresql://localhost/barber_billing_test_fixture");
    vi.stubEnv("SAAS_STRIPE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
    expect(
      (
        await webhook(
          new Request("http://localhost/api/webhooks/stripe-billing", {
            method: "POST",
            body: "{}",
          }),
        )
      ).status,
    ).toBe(401);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
