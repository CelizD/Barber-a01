import { eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import { requireDemoSeedDatabase } from "./demo-seed-safety";
import {
  clientMemberships,
  clients,
  membershipPlans,
  membershipUsageLogs,
  tenants,
  users,
} from "../src/db/schema";

async function seedMemberships() {
  await requireDemoSeedDatabase(pool);
  console.log("[db:seed:memberships] Seeding VIP client membership plans...");

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.slug, "vorantheus-club"))
    .limit(1);

  if (!tenant) {
    console.log("[db:seed:memberships] Flagship tenant not found. Skipping.");
    return;
  }

  const existing = await db
    .select({ id: membershipPlans.id })
    .from(membershipPlans)
    .where(eq(membershipPlans.tenantId, tenant.id))
    .limit(1);

  if (existing.length > 0) {
    console.log("[db:seed:memberships] Already seeded. Skipping.");
    return;
  }

  const [owner] = await db
    .select()
    .from(users)
    .where(eq(users.email, "owner@vorantheus.com"))
    .limit(1);

  const [classicPlan, unlimitedPlan] = await db
    .insert(membershipPlans)
    .values([
      {
        tenantId: tenant.id,
        name: "Club Obsidian — 4 Cortes al Mes",
        description: "Ideal para mantener tu corte impecable cada semana con tarifa preferencial.",
        priceCents: 149000,
        currency: tenant.currency,
        billingCycleDays: 30,
        includedCredits: 4,
        isUnlimited: false,
        benefitsJson: [
          "4 cortes Signature al mes",
          "10% de descuento en productos de grooming",
          "Renovación mensual automática",
        ],
      },
      {
        tenantId: tenant.id,
        name: "Vorantheus Imperial — Corte + Barba Ilimitado",
        description: "Acceso ilimitado a corte y ritual de barba con prioridad en agenda.",
        priceCents: 249000,
        currency: tenant.currency,
        billingCycleDays: 30,
        includedCredits: null,
        isUnlimited: true,
        benefitsJson: [
          "Cortes y perfilados de barba ilimitados",
          "Bebida de cortesía en cada visita",
          "15% de descuento en tienda",
        ],
      },
    ])
    .returning();

  const tenantClients = await db
    .select()
    .from(clients)
    .where(eq(clients.tenantId, tenant.id));

  const now = new Date();
  const nextMonth = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

  if (tenantClients[0] && classicPlan) {
    const [m1] = await db
      .insert(clientMemberships)
      .values({
        tenantId: tenant.id,
        clientId: tenantClients[0].id,
        planId: classicPlan.id,
        status: "ACTIVE",
        creditsRemaining: 3,
        autoRenew: true,
        currentPeriodStart: now,
        currentPeriodEnd: nextMonth,
        renewalsCount: 1,
      })
      .returning();

    await db.insert(membershipUsageLogs).values({
      tenantId: tenant.id,
      membershipId: m1.id,
      action: "CONSUME",
      creditsDelta: -1,
      creditsAfter: 3,
      notes: "Corte Signature Vorantheus",
      actorUserId: owner?.id ?? null,
    });
  }

  if (tenantClients[1] && unlimitedPlan) {
    await db.insert(clientMemberships).values({
      tenantId: tenant.id,
      clientId: tenantClients[1].id,
      planId: unlimitedPlan.id,
      status: "ACTIVE",
      creditsRemaining: null,
      autoRenew: true,
      currentPeriodStart: now,
      currentPeriodEnd: nextMonth,
      renewalsCount: 0,
    });
  }

  console.log("[db:seed:memberships] Done.");
}

seedMemberships()
  .catch((err) => {
    console.error("[db:seed:memberships] failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end();
  });
