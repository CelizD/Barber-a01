import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { integrityDatabase } from "../scripts/f03-07-05-integrity";
import { resolvePayrollWindow } from "../src/modules/payroll/window";

describe("F04.20 payroll settlement", () => {
  it.skipIf(process.env.F03_INTEGRITY_INTEGRATION !== "true")("serializes concurrent payouts, permits consecutive periods, blocks unresolved payments and cross-tenant access", async () => {
    const fixtureUrl = integrityDatabase(process.env.DATABASE_URL, process.env.F03_INTEGRITY_CONFIRM);
    const pool = new Pool({ connectionString: fixtureUrl });
    const { recordPayrollPayout } = await import("../src/modules/payroll/service");
    const ids: string[] = [];
    try {
      for (let i = 0; i < 2; i++) {
        const { rows: [tenant] } = await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Payroll QA') RETURNING id", ["payroll-qa-" + randomUUID()]);
        ids.push(tenant.id);
      }
      const tenantId = ids[0];
      const { rows: [barber] } = await pool.query("INSERT INTO barbers(tenant_id,display_name) VALUES($1,'QA Barber') RETURNING id",[tenantId]);
      const { rows: [owner] } = await pool.query("INSERT INTO users(tenant_id,email,full_name,password_hash,role) VALUES($1,$2,'QA Owner','fixture-only','OWNER') RETURNING id",[tenantId, randomUUID()+"@example.invalid"]);
      const firstEnd = new Date(Date.now() - 20000);
      const secondEnd = new Date(Date.now() - 10000);
      const insertSale = async (date: Date, paymentStatus = "PAID") => {
        await pool.query("INSERT INTO pos_sales(tenant_id,barber_id,payment_method,payment_status,service_subtotal_cents,total_cents,commission_cents,created_at) VALUES($1,$2,'CASH',$3,10000,10000,4000,$4)",[tenantId,barber.id,paymentStatus,date]);
      };
      await insertSale(new Date(firstEnd.getTime()-1000));
      const first = { tenantId, barberId: barber.id, actorUserId: owner.id, period: "week" as const,
        expectedStart: resolvePayrollWindow("week",firstEnd).periodStart.toISOString(),
        expectedEnd: firstEnd.toISOString(), expectedAmountCents: 4000 };
      const results = await Promise.allSettled([recordPayrollPayout(first), recordPayrollPayout(first)]);
      expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
      await insertSale(new Date(firstEnd.getTime()+1000),"PENDING_LINK");
      const second = { ...first, period: "month" as const, expectedStart: firstEnd.toISOString(), expectedEnd: secondEnd.toISOString() };
      await expect(recordPayrollPayout(second)).rejects.toThrow("cobros pendientes");
      await pool.query("UPDATE pos_sales SET payment_status='PAID' WHERE tenant_id=$1 AND payment_status='PENDING_LINK'",[tenantId]);
      await expect(recordPayrollPayout({...second, expectedAmountCents:1})).rejects.toThrow("importe cambió");
      await expect(recordPayrollPayout({...second, tenantId:ids[1]})).rejects.toThrow("Barbero no encontrado");
      const payout = await recordPayrollPayout(second);
      expect(payout.totalPayoutCents).toBe(4000);
      const totals = await pool.query("SELECT count(*)::int AS n,sum(total_payout_cents)::int AS total FROM payroll_payouts WHERE tenant_id=$1",[tenantId]);
      expect(totals.rows[0]).toEqual({n:2,total:8000});
      expect((await pool.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='PAYROLL_PAYOUT_RECORDED'",[tenantId])).rows[0].n).toBe(2);
    } finally {
      for (const id of ids) {
        await pool.query("DELETE FROM audit_logs WHERE tenant_id=$1",[id]);
        await pool.query("DELETE FROM tenants WHERE id=$1",[id]);
      }
      await pool.end();
    }
  });
});
