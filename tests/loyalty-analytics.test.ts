import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { db } from "@/db";
import { tenants, clients, saasPlans, saasSubscriptions } from "@/db/schema";
import {
  loyaltyFeatureEnabled,
  tenantLoyaltyReport,
  staffLoyaltyReport,
  loyaltyReportCsv,
  safeCsvLabel,
} from "@/modules/loyalty/analytics";
import { hasStaffPermission } from "@/lib/security/staff-permissions";
it("restricts staff reporting and escapes spreadsheet formulas", () => {
  expect(hasStaffPermission("SUPPORT", "loyalty:read")).toBe(false);
  expect(hasStaffPermission("SALES", "loyalty:read")).toBe(false);
  expect(hasStaffPermission("AUDITOR", "loyalty:read")).toBe(true);
  expect(safeCsvLabel("  =1+1")).toBe("'  =1+1");
  expect(safeCsvLabel("+SUM(1,2)")).toBe("'+SUM(1,2)");
});
it("isolates shops, calculates confirmed cohort retention and respects explicit plan flags", async () => {
  const tag = randomUUID();
  const [plan] = await db
    .insert(saasPlans)
    .values({
      code: "f06-" + tag.slice(0, 8),
      name: "Test",
      featureFlagsJson: {
        loyalty_campaigns: false,
        loyalty_wallet: false,
        loyalty_analytics: true,
      },
    })
    .returning();
  const [a, b] = await db
    .insert(tenants)
    .values([
      { name: "=A", slug: "f06-a-" + tag, planId: plan.id },
      { name: "B", slug: "f06-b-" + tag, currency: "USD" },
    ])
    .returning();
  try {
    expect(await loyaltyFeatureEnabled(a.id, "loyalty_analytics")).toBe(true);
    expect(await loyaltyFeatureEnabled(a.id, "loyalty_campaigns")).toBe(false);
    expect(await loyaltyFeatureEnabled(a.id, "loyalty_wallet")).toBe(false);
    expect(await loyaltyFeatureEnabled(randomUUID(), "loyalty_wallet")).toBe(false);
    await db
      .insert(saasSubscriptions)
      .values({
        tenantId: a.id,
        planId: plan.id,
        status: "CANCELLED",
        currentPeriodEnd: new Date(Date.now() + 86400000),
      });
    expect(await loyaltyFeatureEnabled(a.id, "loyalty_analytics")).toBe(false);
    await db
      .update(saasSubscriptions)
      .set({ status: "ACTIVE" })
      .where(eq(saasSubscriptions.tenantId, a.id));
    expect(await loyaltyFeatureEnabled(a.id, "loyalty_analytics")).toBe(true);
    const [c] = await db
      .insert(clients)
      .values({ tenantId: a.id, fullName: "Test", phone: "123" })
      .returning();
    await db.execute(
      sql`INSERT INTO public.loyalty_enrollments(tenant_id,client_id,enrolled_at) VALUES(${a.id}::uuid,${c.id}::uuid,now()-interval '70 days')`,
    );
    // Financial journal is intentionally immutable; use synthetic sale IDs and transactions.
    const sale = async (days: number, amount: number, refund: number) => {
      const id = randomUUID(),
        at = new Date(Date.now() - days * 86400000).toISOString();
      await db.execute(
        sql`INSERT INTO public.pos_sales(id,tenant_id,client_id,payment_method,payment_status,total_cents,service_subtotal_cents,created_at) VALUES(${id}::uuid,${a.id}::uuid,${c.id}::uuid,'CARD','PAID',${amount},${amount},${at}::timestamptz)`,
      );
      await db.execute(
        sql`INSERT INTO public.financial_entries(tenant_id,reference_type,reference_id,kind,method,amount_cents,currency,resource_id,created_at) VALUES(${a.id}::uuid,'pos_sale',${id}::uuid,'CAPTURE','stripe',${amount},'MXN',${randomUUID()},${at}::timestamptz)`,
      );
      if (refund)
        await db.execute(
          // Timestamp fixtures explicitly inside the report window, after the capture.
          // Database timestamps have microsecond precision but JS report cutoffs have milliseconds.
          sql`INSERT INTO public.financial_entries(tenant_id,reference_type,reference_id,kind,method,amount_cents,currency,resource_id,created_at) VALUES(${a.id}::uuid,'pos_sale',${id}::uuid,'REFUND','stripe',${-refund},'MXN',${randomUUID()},${at}::timestamptz + interval '1 hour')`,
        );
    };
    await sale(40, 10000, 0);
    await sale(10, 10000, 2000);
    await sale(5, 5000, 0);
    await sale(2, 4000, 4000);
    const { report: r, from, to } = await tenantLoyaltyReport(a.id, 30);
    expect(r).toMatchObject({
      enrolled: 1,
      activeClients: 1,
      repeatClients: 1,
      previousClients: 1,
      retainedClients: 1,
      purchases: 2,
      grossCents: 19000,
      refundCents: 6000,
      netCents: 13000,
    });
    expect((await tenantLoyaltyReport(b.id, 30)).report).toMatchObject({
      enrolled: 0,
      netCents: 0,
    });
    const staff = await staffLoyaltyReport(30, a.id, 0, true);
    expect(staff.shops).toHaveLength(1);
    expect(staff.global[0]).toMatchObject({ currency: "MXN", netCents: "13000" });
    expect(loyaltyReportCsv([{ name: a.name, report: r! }], from, to)).toContain("'=A");
  } finally {
    await db.delete(tenants).where(eq(tenants.id, a.id));
    await db.delete(tenants).where(eq(tenants.id, b.id));
    await db.delete(saasPlans).where(eq(saasPlans.id, plan.id));
  }
});
