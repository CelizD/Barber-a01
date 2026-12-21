import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { pool } from "@/db";
import {
  isStaffBillingSchemaReady,
  listBillingOverview,
  issueTenantInvoice,
  updateTenantSubscription,
  StaffBillingSchemaUnavailableError,
} from "@/modules/admin/service";

describe("Staff dashboard during staged billing migration", () => {
  it("keeps existing billing records readable and fails closed when authority is unknown", async () => {
    const incomplete = process.env.STAFF_BILLING_EXPECT_INCOMPLETE === "true";
    const url = new URL(process.env.DATABASE_URL ?? "postgresql://localhost/vorantheus_barber");
    if (!["localhost", "127.0.0.1"].includes(url.hostname))
      throw new Error("This fixture requires a local disposable database");
    if (incomplete && !url.pathname.startsWith("/barber_release_test_"))
      throw new Error("Incomplete schema checks require a dedicated release test database");
    expect(await isStaffBillingSchemaReady()).toBe(!incomplete);

    const plan = randomUUID(),
      tenant = randomUUID(),
      sub = randomUUID(),
      invoice = randomUUID();
    const planCode = "rollout-" + plan.slice(0, 12);
    try {
      await pool.query(
        "INSERT INTO saas_plans(id,code,name,price_cents) VALUES($1,$2,'Rollout fixture',49900)",
        [plan, planCode],
      );
      await pool.query(
        "INSERT INTO tenants(id,slug,name,plan_id) VALUES($1,$2,'Rollout fixture',$3)",
        [tenant, tenant, plan],
      );
      await pool.query(
        "INSERT INTO saas_subscriptions(id,tenant_id,plan_id,current_period_end) VALUES($1,$2,$3,now()+interval '30 days')",
        [sub, tenant, plan],
      );
      await pool.query(
        "INSERT INTO saas_invoices(id,tenant_id,subscription_id,invoice_number,amount_cents,period_label) VALUES($1,$2,$3,$4,49900,'fixture')",
        [invoice, tenant, sub, invoice],
      );

      const result = await listBillingOverview();
      expect(result.schemaReady).toBe(!incomplete);
      expect(result.subscriptions.find((s) => s.id === sub)).toMatchObject({
        effectivePriceCents: 49900,
        managed: incomplete ? null : false,
        stripeManaged: incomplete ? null : false,
      });
      expect(result.invoices.find((i) => i.id === invoice)).toMatchObject({
        amountCents: 49900,
        managed: incomplete ? null : false,
        stripeManaged: incomplete ? null : false,
        refundedCents: incomplete ? null : 0,
      });
      if (incomplete) {
        await expect(
          updateTenantSubscription({ tenantId: tenant, planCode, actorAdminId: randomUUID() }),
        ).rejects.toBeInstanceOf(StaffBillingSchemaUnavailableError);
        await expect(
          issueTenantInvoice({
            tenantId: tenant,
            periodLabel: "blocked",
            actorAdminId: randomUUID(),
          }),
        ).rejects.toBeInstanceOf(StaffBillingSchemaUnavailableError);
        expect(
          (
            await pool.query(
              "SELECT count(*)::int AS count FROM saas_invoices WHERE tenant_id=$1",
              [tenant],
            )
          ).rows[0].count,
        ).toBe(1);
      }
    } finally {
      await pool.query("DELETE FROM tenants WHERE id=$1", [tenant]);
      await pool.query("DELETE FROM saas_plans WHERE id=$1", [plan]);
    }
  });
});
