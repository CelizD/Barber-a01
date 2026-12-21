import { describe, expect, it } from "vitest";
import { pool } from "@/db";
import { randomUUID } from "node:crypto";
import { enrollBilling, processBillingTenant, reconcileInvoice } from "@/modules/billing/lifecycle";

describe("F02.10 managed subscription database lifecycle", () => {
  it("issues one invoice per cycle, suspends and reactivates after exact reconciliation", async () => {
    const id = randomUUID();
    const actor = (await pool.query("SELECT id FROM users WHERE role='SUPER_ADMIN' LIMIT 1"))
      .rows[0].id;
    const plan = (await pool.query("SELECT id FROM saas_plans WHERE code='starter'")).rows[0].id;
    const due = new Date(Date.now() - 86400000);
    try {
      await pool.query(
        "INSERT INTO tenants(id,slug,name,plan_id) VALUES($1,$2,'Billing fixture',$3)",
        [id, "billing-" + id, plan],
      );
      await pool.query(
        `INSERT INTO saas_subscriptions(tenant_id,plan_id,status,billing_cycle,effective_price_cents,current_period_start,current_period_end)
        VALUES($1,$2,'TRIALING','MONTHLY',25000,$3,$4)`,
        [id, plan, new Date(due.getTime() - 7 * 86400000), due],
      );
      await enrollBilling(id, actor);
      await Promise.all([processBillingTenant(id), processBillingTenant(id)]);
      const invoices = (
        await pool.query("SELECT id,amount_cents,status FROM saas_invoices WHERE tenant_id=$1", [
          id,
        ])
      ).rows;
      expect(invoices).toHaveLength(1);
      expect(invoices[0]).toMatchObject({ amount_cents: 25000, status: "OPEN" });
      await processBillingTenant(id, new Date(due.getTime() + 3 * 86400000));
      expect(
        (await pool.query("SELECT status FROM tenants WHERE id=$1", [id])).rows[0].status,
      ).toBe("SUSPENDED");
      await expect(
        reconcileInvoice(invoices[0].id, "REF-" + id, 24999, "MXN", actor),
      ).rejects.toThrow("PAYMENT_MISMATCH");
      await Promise.all([
        reconcileInvoice(invoices[0].id, "REF-" + id, 25000, "MXN", actor),
        reconcileInvoice(invoices[0].id, "REF-" + id, 25000, "MXN", actor),
      ]);
      expect(
        (await pool.query("SELECT status FROM tenants WHERE id=$1", [id])).rows[0].status,
      ).toBe("ACTIVE");
      expect(
        (await pool.query("SELECT status FROM saas_invoices WHERE id=$1", [invoices[0].id])).rows[0]
          .status,
      ).toBe("PAID");
      expect(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM saas_billing_receipts WHERE invoice_id=$1",
            [invoices[0].id],
          )
        ).rows[0].n,
      ).toBe(1);
    } finally {
      await pool.query("DELETE FROM tenants WHERE id=$1", [id]);
    }
  });
});
