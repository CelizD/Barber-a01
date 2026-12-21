import { describe, expect, it } from "vitest";
import { pool } from "@/db";
import { randomUUID } from "node:crypto";
describe("F02.11 exclusive billing authority", () => {
  it("disallows both billing engines in either insertion order", async () => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const {
        rows: [plan],
      } = await c.query("SELECT id FROM saas_plans WHERE code='starter'");
      for (const stripeFirst of [true, false]) {
        const tenant = randomUUID(),
          sub = randomUUID();
        await c.query(
          "INSERT INTO tenants(id,slug,name,plan_id) VALUES($1,$2,'Stripe fixture',$3)",
          [tenant, "stripe-" + tenant, plan.id],
        );
        await c.query(
          "INSERT INTO saas_subscriptions(id,tenant_id,plan_id,current_period_end) VALUES($1,$2,$3,now()+interval '7 days')",
          [sub, tenant, plan.id],
        );
        const local =
          "INSERT INTO saas_billing_accounts(subscription_id,first_cycle) VALUES($1,true)";
        const stripe =
          "INSERT INTO saas_stripe_contracts(subscription_id,amount_cents,currency,interval_months,trial_end) VALUES($1,49900,'MXN',1,now()+interval '7 days')";
        await c.query(stripeFirst ? stripe : local, [sub]);
        await c.query("SAVEPOINT conflict");
        await expect(c.query(stripeFirst ? local : stripe, [sub])).rejects.toMatchObject({
          code: "23514",
        });
        await c.query("ROLLBACK TO SAVEPOINT conflict");
      }
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});
