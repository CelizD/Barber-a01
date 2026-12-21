import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as cron } from "@/app/api/cron/saas-billing/route";
import { POST as webhook } from "@/app/api/webhooks/saas-billing/route";
import { createTestCheckout } from "@/modules/billing/lifecycle";
afterEach(() => vi.unstubAllEnvs());
describe("SaaS billing activation gates", () => {
  it("requires authentication and explicit opt-in before touching the DB", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const request = new Request("http://localhost/api/cron/saas-billing", { method: "POST" });
    expect((await cron(request)).status).toBe(503);
    vi.stubEnv("CRON_SECRET", "fixture");
    expect((await cron(request)).status).toBe(401);
    vi.stubEnv("SAAS_BILLING_ENABLED", "false");
    const result = await cron(
      new Request(request.url, { method: "POST", headers: { authorization: "Bearer fixture" } }),
    );
    expect(await result.json()).toEqual({ ok: true, skipped: "disabled" });
  });
  it("does not accept Stripe Checkout or webhooks in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SAAS_STRIPE_TEST_ENABLED", "true");
    await expect(createTestCheckout("fixture", "fixture")).rejects.toThrow("STRIPE_TEST_DISABLED");
    expect(
      (
        await webhook(
          new Request("http://localhost/api/webhooks/saas-billing", { method: "POST", body: "{}" }),
        )
      ).status,
    ).toBe(503);
  });
});
