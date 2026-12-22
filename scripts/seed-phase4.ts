import { eq, inArray } from "drizzle-orm";
import { db, pool } from "../src/db";
import { requireDemoSeedDatabase, DEMO_TENANT_SLUGS } from "./demo-seed-safety";
import { saasInvoices, saasPlans, saasSubscriptions, tenants } from "../src/db/schema";

async function seedPhase4() {
  await requireDemoSeedDatabase(pool);
  console.log("[db:seed:phase4] Seeding SaaS subscriptions and billing invoices...");

  const allTenants = await db
    .select()
    .from(tenants)
    .where(inArray(tenants.slug, [...DEMO_TENANT_SLUGS]));
  const allPlans = await db.select().from(saasPlans);
  const defaultPlan = allPlans.find((p) => p.code === "pro") ?? allPlans[0];
  if (!defaultPlan) return;

  const now = new Date();
  const nextMonth = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const periodLabel = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;

  let idx = 1;
  for (const tenant of allTenants) {
    const existingSub = await db
      .select()
      .from(saasSubscriptions)
      .where(eq(saasSubscriptions.tenantId, tenant.id))
      .limit(1);

    if (existingSub.length > 0) continue;

    const plan = allPlans.find((p) => p.id === tenant.planId) ?? defaultPlan;

    const [sub] = await db
      .insert(saasSubscriptions)
      .values({
        tenantId: tenant.id,
        planId: plan.id,
        status: tenant.status === "ACTIVE" ? "ACTIVE" : "PAST_DUE",
        currentPeriodStart: now,
        currentPeriodEnd: nextMonth,
      })
      .returning();

    await db
      .insert(saasInvoices)
      .values({
        tenantId: tenant.id,
        subscriptionId: sub.id,
        invoiceNumber: `VOR-${periodLabel}-${String(idx).padStart(4, "0")}`,
        amountCents: plan.priceCents,
        currency: plan.currency,
        status: "PAID",
        periodLabel,
        paidAt: now,
      })
      .onConflictDoNothing();

    idx += 1;
  }

  console.log("[db:seed:phase4] Done.");
}

seedPhase4()
  .catch((err) => {
    console.error("[db:seed:phase4] failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end();
  });
