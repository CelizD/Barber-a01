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
    await db.insert(saasSubscriptions).values({
      tenantId: a.id,
      planId: plan.id,
      status: "CANCELLED",
      currentPeriodEnd: new Date(Date.now() + 86400000),
    });
    expect(await loyaltyFeatureEnabled(a.id, "loyalty_analytics")).toBe(false);
    expect(await tenantLoyaltyReport(a.id, 30, true)).toMatchObject({
      allowed: false,
      report: null,
    });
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
    const sale = async (
      days: number,
      amount: number,
      refund: number,
      options: {
        refundCurrency?: string;
        captureCurrency?: string;
        refundOffset?: string;
        discount?: number;
      } = {},
    ) => {
      const id = randomUUID(),
        at = new Date(Date.now() - days * 86400000).toISOString();
      await db.execute(
        sql`INSERT INTO public.pos_sales(id,tenant_id,client_id,payment_method,payment_status,total_cents,service_subtotal_cents,loyalty_discount_cents,created_at) VALUES(${id}::uuid,${a.id}::uuid,${c.id}::uuid,'CARD','PAID',${amount},${amount + (options.discount ?? 0)},${options.discount ?? 0},${at}::timestamptz)`,
      );
      await db.execute(
        sql`INSERT INTO public.financial_entries(tenant_id,reference_type,reference_id,kind,method,amount_cents,currency,resource_id,created_at) VALUES(${a.id}::uuid,'pos_sale',${id}::uuid,'CAPTURE','stripe',${amount},${options.captureCurrency ?? "MXN"},${randomUUID()},${at}::timestamptz)`,
      );
      if (refund)
        await db.execute(
          // Timestamp fixtures explicitly inside the report window, after the capture.
          // Database timestamps have microsecond precision but JS report cutoffs have milliseconds.
          sql`INSERT INTO public.financial_entries(tenant_id,reference_type,reference_id,kind,method,amount_cents,currency,resource_id,created_at) VALUES(${a.id}::uuid,'pos_sale',${id}::uuid,'REFUND','stripe',${-refund},${options.refundCurrency ?? "MXN"},${randomUUID()},${at}::timestamptz + ${options.refundOffset ?? "1 hour"}::interval)`,
        );
      if (options.discount)
        await db.execute(sql`INSERT INTO public.loyalty_pos_redemptions(tenant_id,sale_id,client_id,kind,source_id,benefit_name,points_spent,discount_cents,created_at)
       VALUES(${a.id}::uuid,${id}::uuid,${c.id}::uuid,'COUPON',${randomUUID()}::uuid,'fixture',0,${options.discount},${at}::timestamptz)`);
    };
    await sale(80, 9999, 0); // capture before enrollment must not count
    await sale(40, 10000, 0);
    await sale(10, 10000, 2000, { discount: 1000 });
    await sale(5, 5000, 0);
    await sale(2, 4000, 4000);
    await sale(3, 3000, 1000, { refundCurrency: "USD" });
    await sale(3, 3000, 4000);
    await sale(3, 3000, 1000, { refundOffset: "-1 hour" });
    await sale(3, 3000, 0, { captureCurrency: "USD" });
    await sale(3, 1000, 1000, { refundOffset: "10 days" }); // refund after cutoff is ignored
    await db.execute(sql`INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason,created_at)
       VALUES(${a.id}::uuid,${c.id}::uuid,'BONUS',20,'fixture',now()-interval '3 days')`);
    await db.execute(sql`INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason,created_at)
       VALUES(${a.id}::uuid,${c.id}::uuid,'REDEEM',-4,'fixture',now()-interval '2 days')`);
    await db.execute(sql`INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason,created_at)
       VALUES(${a.id}::uuid,${c.id}::uuid,'REVERSAL',-3,'fixture',now()-interval '1 day')`);

    await db.execute(
      sql`INSERT INTO public.loyalty_programs(tenant_id,expiry_days) VALUES(${a.id}::uuid,1)`,
    );
    await db.execute(sql`INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason,created_at)
      VALUES(${a.id}::uuid,${c.id}::uuid,'BONUS',7,'expired fixture',now()-interval '10 days')`);
    await db.execute(sql`SELECT public.loyalty_expire(${a.id}::uuid,${c.id}::uuid)`);
    // The SQL event time has microsecond precision; wait beyond the JS millisecond cutoff.
    await db.execute(sql`SELECT pg_sleep(0.01)`);
    const { report: r, from, to } = await tenantLoyaltyReport(a.id, 30);
    expect(r).toMatchObject({
      enrolled: 1,
      activeClients: 1,
      repeatClients: 1,
      previousClients: 1,
      retainedClients: 1,
      purchases: 3,
      grossCents: 20000,
      refundCents: 6000,
      netCents: 14000,
      redemptionCount: 1,
      redemptionGrossCents: 10000,
      redemptionNetCents: 8000,
      nominalDiscountCents: 1000,
      currencyMismatch: 2,
      refundMismatch: 2,
      pointsEarned: 27,
      pointsSpent: 4,
      pointsReversed: 3,
      pointsExpired: 7,
    });
    expect((await tenantLoyaltyReport(b.id, 30)).report).toMatchObject({
      enrolled: 0,
      netCents: 0,
    });
    const staff = await staffLoyaltyReport(30, a.id, 0, true);
    expect(staff.shops).toHaveLength(1);
    expect(staff.global[0]).toMatchObject({
      currency: "MXN",
      netCents: "14000",
      currencyMismatch: "2",
      refundMismatch: "2",
      pointsEarned: "27",
      pointsExpired: "7",
      purchases: "3",
    });
    const global = await staffLoyaltyReport(30, null, 0, false);
    expect(global.global.map((g) => g.currency)).toEqual(expect.arrayContaining(["USD", "MXN"]));
    expect(global.audit).toEqual([]);
    const publicGrant = await db.execute(
      sql`SELECT EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a WHERE p.oid='public.loyalty_tenant_report(uuid,timestamptz,timestamptz)'::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE') AS allowed`,
    );
    expect(publicGrant.rows[0].allowed).toBe(false);
    for (const role of ["anon", "authenticated"]) {
      const exists = await db.execute(sql`SELECT 1 FROM pg_roles WHERE rolname=${role}`);
      if (!exists.rows.length) continue;
      const result = await db.execute(
        sql`SELECT has_function_privilege(${role},'public.loyalty_tenant_report(uuid,timestamptz,timestamptz)','EXECUTE') AS allowed`,
      );
      expect(result.rows[0].allowed).toBe(false);
    }
    expect((await tenantLoyaltyReport(a.id, 90)).report?.netCents).toBe(24000);
    expect(loyaltyReportCsv([{ name: a.name, report: r! }], from, to)).toContain("'=A");
  } finally {
    await db.delete(tenants).where(eq(tenants.id, a.id));
    await db.delete(tenants).where(eq(tenants.id, b.id));
    await db.delete(saasPlans).where(eq(saasPlans.id, plan.id));
  }
});

it("paginates Staff without losing global totals and rejects expired or suspended entitlements", async () => {
  const tag = randomUUID();
  const rows = await db
    .insert(tenants)
    .values(
      Array.from({ length: 52 }, (_, i) => ({
        name: `F06 page ${tag} ${String(i).padStart(2, "0")}`,
        slug: `f06-page-${tag}-${i}`,
        currency: i % 2 ? "USD" : "MXN",
      })),
    )
    .returning();
  const [plan] = await db
    .insert(saasPlans)
    .values({
      name: "F06 test plan",
      code: "f06-p-" + tag.slice(0, 8),
      featureFlagsJson: { loyalty_analytics: true, loyalty_campaigns: false, loyalty_wallet: true },
    })
    .returning();
  try {
    // Snapshot page boundaries across the complete tenant set, not just the test rows.
    const first = await staffLoyaltyReport(30, null, 0, false);
    const second = await staffLoyaltyReport(30, null, 50, false);
    expect(first.shops).toHaveLength(50);
    expect(first.hasMore).toBe(true);
    expect(first.shops.some((s) => second.shops.some((t) => t.id === s.id))).toBe(false);
    expect(first.global).toEqual(second.global);
    const count = first.global.reduce((n, g) => n + Number(g.shops), 0);
    expect(count).toBeGreaterThanOrEqual(52);
    expect(JSON.stringify(first)).not.toContain("email");
    const id = rows[0].id;
    await db.insert(saasSubscriptions).values({
      tenantId: id,
      planId: plan.id,
      status: "ACTIVE",
      currentPeriodEnd: new Date(Date.now() - 1000),
    });
    expect(await loyaltyFeatureEnabled(id, "loyalty_analytics")).toBe(false);
    await db
      .update(saasSubscriptions)
      .set({
        status: "TRIALING",
        currentPeriodEnd: new Date(Date.now() + 86400000),
        trialEndsAt: new Date(Date.now() - 1000),
      })
      .where(eq(saasSubscriptions.tenantId, id));
    expect(await loyaltyFeatureEnabled(id, "loyalty_analytics")).toBe(false);
    await db
      .update(saasSubscriptions)
      .set({ status: "ACTIVE", trialEndsAt: null })
      .where(eq(saasSubscriptions.tenantId, id));
    expect(await loyaltyFeatureEnabled(id, "loyalty_analytics")).toBe(true);
    expect(await loyaltyFeatureEnabled(id, "loyalty_campaigns")).toBe(false);
    await db.update(tenants).set({ status: "SUSPENDED" }).where(eq(tenants.id, id));
    expect(await loyaltyFeatureEnabled(id, "loyalty_analytics")).toBe(false);
  } finally {
    await db.delete(tenants).where(sql`${tenants.slug} LIKE ${"f06-page-" + tag + "-%"}`);
    await db.delete(saasPlans).where(eq(saasPlans.id, plan.id));
  }
});
