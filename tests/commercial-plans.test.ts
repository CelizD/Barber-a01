import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { db } from "@/db";
import { barbers, branches, saasPlans, tenants, users } from "@/db/schema";
import { commercialLimitMessage } from "@/modules/billing/plan-limits";
import { loyaltyFeatureEnabled } from "@/modules/loyalty/analytics";

it("publishes approved prices, limits and supported feature entitlements", async () => {
  const rows = await db.select().from(saasPlans).where(eq(saasPlans.signupAvailable, true));
  for (const [code, priceCents, maxBarbers, maxReceptionists, maxBranches, photoStorageGb] of [
    ["starter", 49900, 3, 1, 1, 1],
    ["pro", 99900, 12, 4, 2, 5],
    ["enterprise", 199900, 50, 15, 10, 20],
  ] as const) {
    expect(rows.find(row => row.code === code)).toMatchObject({
      priceCents, currency: "MXN", maxBarbers, maxReceptionists, maxBranches, photoStorageGb,
    });
  }
});

it("limits active capacity, serializes competing writes, and keeps existing records after plan downgrade", async () => {
  const tag = randomUUID();
  const [starter] = await db.select().from(saasPlans).where(eq(saasPlans.code, "starter"));
  const [pro] = await db.select().from(saasPlans).where(eq(saasPlans.code, "pro"));
  const [shop] = await db.insert(tenants).values({ slug: "quota-" + tag, name: "Quota test", planId: starter.id }).returning();
  try {
    expect(await loyaltyFeatureEnabled(shop.id, "loyalty_wallet")).toBe(true);
    expect(await loyaltyFeatureEnabled(shop.id, "loyalty_campaigns")).toBe(false);
    expect(await loyaltyFeatureEnabled(shop.id, "loyalty_analytics")).toBe(false);
    const attempt = (name: string) => db.insert(barbers).values({ tenantId: shop.id, displayName: name }).returning();
    const outcomes = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => attempt("Barber " + i)));
    expect(outcomes.filter(row => row.status === "fulfilled")).toHaveLength(3);
    const failures = outcomes.filter(row => row.status === "rejected");
    expect(failures).toHaveLength(2);
    for (const f of failures) expect(commercialLimitMessage(f.reason)).toContain("barberos");
    const [inactive] = await db.insert(barbers).values({ tenantId: shop.id, displayName: "Inactive", isActive: false }).returning();
    await expect(db.update(barbers).set({ isActive: true }).where(eq(barbers.id, inactive.id))).rejects.toSatisfy(
      (e: unknown) => !!commercialLimitMessage(e),
    );
    await db.insert(users).values({ tenantId: shop.id, email: "r1-" + tag + "@example.invalid", fullName: "R1", passwordHash: "fixture", role: "RECEPTIONIST" });
    await expect(db.insert(users).values({ tenantId: shop.id, email: "r2-" + tag + "@example.invalid", fullName: "R2", passwordHash: "fixture", role: "RECEPTIONIST" })).rejects.toSatisfy(
      (e: unknown) => !!commercialLimitMessage(e),
    );
    await db.insert(branches).values({ tenantId: shop.id, name: "One" });
    await expect(db.insert(branches).values({ tenantId: shop.id, name: "Two" })).rejects.toSatisfy(
      (e: unknown) => !!commercialLimitMessage(e),
    );
    await db.update(tenants).set({ planId: pro.id }).where(eq(tenants.id, shop.id));
    expect(await loyaltyFeatureEnabled(shop.id, "loyalty_analytics")).toBe(true);
    await attempt("Extra");
    await db.update(tenants).set({ planId: starter.id }).where(eq(tenants.id, shop.id));
    expect(await db.select().from(barbers).where(eq(barbers.tenantId, shop.id))).toHaveLength(5);
    await expect(attempt("Over quota")).rejects.toSatisfy((e: unknown) => !!commercialLimitMessage(e));
  } finally {
    await db.delete(tenants).where(eq(tenants.id, shop.id));
  }
});
