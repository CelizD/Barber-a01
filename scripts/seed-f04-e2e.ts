// Dedicated synthetic fixture, never used in production.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import {
  clients,
  clientEmailVerifications,
  clientHistoryClaims,
  loyaltyEnrollments,
  loyaltyRewards,
  tenants,
  users,
} from "../src/db/schema";
import { hashPassword } from "../src/lib/auth/password";
import { configureProgram } from "../src/modules/loyalty/service";
import { awardLoyaltyPoints } from "../src/modules/marketing/service";
import { requireDemoSeedDatabase } from "./demo-seed-safety";

async function main() {
  await requireDemoSeedDatabase(pool);
  const email = "f04-client@example.invalid";
  const [existing] = await db.select().from(users).where(eq(users.email, email));
  if (existing) throw Error("F04 fixture already exists; use a fresh disposable database");
  const [tenant] = await db.select().from(tenants).where(eq(tenants.slug, "vorantheus-club"));
  const [owner] = await db.select().from(users).where(eq(users.email, "owner@vorantheus.com"));
  const [other] = await db.select().from(tenants).where(eq(tenants.slug, "obsidian-cuts"));
  if (!tenant || !owner || !other) throw Error("Missing demo tenants");
  await configureProgram(tenant.id, owner.id, {
    isActive: true,
    mode: "SPEND",
    points: 1,
    spendStepCents: 10000,
  });
  await db.transaction(async (tx) => {
    const [clientUser] = await tx
      .insert(users)
      .values({
        email,
        role: "CLIENT",
        fullName: "Cliente F04 fixture",
        passwordHash: hashPassword("FixtureF04-client123!"),
      })
      .returning();
    const [client] = await tx
      .insert(clients)
      .values({
        tenantId: tenant.id,
        userId: clientUser.id,
        email,
        phone: "+525500000042",
        fullName: clientUser.fullName,
      })
      .returning();
    await tx
      .insert(clientEmailVerifications)
      .values({
        userId: clientUser.id,
        email,
        nonce: randomUUID(),
        sentAt: new Date(),
        expiresAt: new Date(Date.now() + 60000),
        verifiedAt: new Date(),
      });
    await tx
      .insert(clientHistoryClaims)
      .values({
        tenantId: tenant.id,
        clientId: client.id,
        userId: clientUser.id,
        email,
        status: "APPROVED",
      });
    await tx.insert(loyaltyEnrollments).values({ tenantId: tenant.id, clientId: client.id });
    await tx
      .insert(loyaltyRewards)
      .values({
        tenantId: tenant.id,
        name: "F04 recompensa fixture",
        pointsRequired: 10,
        discountPercent: 25,
      });
    await tx
      .insert(users)
      .values({
        tenantId: other.id,
        role: "OWNER",
        email: "f04-other@example.invalid",
        fullName: "Owner F04 other fixture",
        passwordHash: hashPassword("FixtureF04-owner123!"),
      });
  });
  const [client] = await db.select().from(clients).where(eq(clients.email, email));
  await awardLoyaltyPoints({
    tenantId: tenant.id,
    clientId: client.id,
    actorUserId: owner.id,
    reason: "F04 fixture",
    points: 100,
  });
  console.log("F04 isolated browser fixture seeded");
}
main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : "F04 fixture failed");
    process.exitCode = 1;
  })
  .finally(() => pool.end());
