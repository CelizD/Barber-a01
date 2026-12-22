import { eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import { requireDemoSeedDatabase } from "./demo-seed-safety";
import {
  clients,
  loyaltyRewards,
  loyaltyTransactions,
  marketingCampaigns,
  offPeakPromotions,
  tenants,
  users,
} from "../src/db/schema";

async function seedPhase3() {
  await requireDemoSeedDatabase(pool);
  console.log("[db:seed:phase3] Seeding Phase 3 loyalty, off-peak promos, and campaigns...");

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.slug, "vorantheus-club"))
    .limit(1);

  if (!tenant) {
    console.log("[db:seed:phase3] Flagship tenant not found. Run pnpm db:seed first.");
    return;
  }

  const existing = await db
    .select({ id: loyaltyRewards.id })
    .from(loyaltyRewards)
    .where(eq(loyaltyRewards.tenantId, tenant.id))
    .limit(1);

  if (existing.length > 0) {
    console.log("[db:seed:phase3] Phase 3 data already seeded. Skipping.");
    return;
  }

  const [owner] = await db
    .select()
    .from(users)
    .where(eq(users.email, "owner@vorantheus.com"))
    .limit(1);

  const tenantClients = await db
    .select()
    .from(clients)
    .where(eq(clients.tenantId, tenant.id));

  await db.insert(loyaltyRewards).values([
    {
      tenantId: tenant.id,
      name: "Ritual Barba & Toalla Caliente Gratis",
      description: "Canjeable al acumular 500 puntos Vorantheus Club.",
      pointsRequired: 500,
      discountPercent: 100,
    },
    {
      tenantId: tenant.id,
      name: "25% OFF en Experiencia Imperial",
      description: "Descuento exclusivo para miembros frecuentes.",
      pointsRequired: 250,
      discountPercent: 25,
    },
  ]);

  if (tenantClients[0]) {
    await db.insert(loyaltyTransactions).values({
      tenantId: tenant.id,
      clientId: tenantClients[0].id,
      type: "EARN",
      pointsDelta: 620,
      reason: "Puntos acumulados por 6 visitas frecuentes",
      actorUserId: owner?.id ?? null,
    });
  }

  if (tenantClients[1]) {
    await db.insert(loyaltyTransactions).values({
      tenantId: tenant.id,
      clientId: tenantClients[1].id,
      type: "EARN",
      pointsDelta: 340,
      reason: "Puntos acumulados por visitas recientes",
      actorUserId: owner?.id ?? null,
    });
  }

  await db.insert(offPeakPromotions).values([
    {
      tenantId: tenant.id,
      name: "Mañanas Obsidian (Lun-Mié)",
      code: "VALLE15",
      discountPercent: 15,
      daysOfWeekJson: [1, 2, 3],
      startTime: "09:00",
      endTime: "13:00",
      isActive: true,
    },
    {
      tenantId: tenant.id,
      name: "Happy Hour de Barba (Jue)",
      code: "BARBA20",
      discountPercent: 20,
      daysOfWeekJson: [4],
      startTime: "12:00",
      endTime: "15:00",
      isActive: true,
    },
  ]);

  await db.insert(marketingCampaigns).values({
    tenantId: tenant.id,
    name: "Bienvenida Vorantheus Club",
    type: "LOYALTY_BLAST",
    channel: "BOTH",
    messageBody: "Ya acumulas puntos en cada visita a Vorantheus Grooming Club.",
    recipientsCount: tenantClients.length,
    status: "SENT",
    sentByUserId: owner?.id ?? null,
  });

  console.log("[db:seed:phase3] Done.");
}

seedPhase3()
  .catch((err) => {
    console.error("[db:seed:phase3] failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end();
  });
