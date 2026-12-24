import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import { requireDemoSeedDatabase } from "./demo-seed-safety";
import {
  saasPlans,
  globalSettings,
  tenants,
  branches,
  users,
  barbers,
  services,
  barberServices,
  barberSchedules,
  clients,
  appointments,
  reviews,
  auditLogs,
} from "../src/db/schema";
import { sealTotpSecret } from "../src/lib/auth/totp-storage";
import { hashPassword } from "../src/lib/auth/password";

function token(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString("hex")}`;
}

async function seed() {
  await requireDemoSeedDatabase(pool);
  console.log("[db:seed] Seeding Vorantheus Barber SaaS...");

  // 1. Global settings
  await db
    .insert(globalSettings)
    .values({
      id: "default",
      defaultCurrency: "MXN",
      defaultLocale: "es-MX",
      defaultTimezone: "America/Mexico_City",
    })
    .onConflictDoNothing();

  // 2. SaaS Plans
  const planRows = [
    {
      code: "starter",
      name: "Starter",
      priceCents: 29900,
      currency: "MXN",
      maxBarbers: 3,
      maxBranches: 1,
      maxReceptionists: 1,
      photoStorageGb: 1,
      featureFlagsJson: { loyalty_wallet: true, loyalty_campaigns: false, loyalty_analytics: false },
      featuresJson: ["Agenda 24/7", "CRM básico", "Recordatorios Email"],
    },
    {
      code: "pro",
      name: "Pro",
      priceCents: 59900,
      currency: "MXN",
      maxBarbers: 12,
      maxBranches: 2,
      maxReceptionists: 4,
      photoStorageGb: 5,
      featuresJson: [
        "Agenda 24/7",
        "CRM avanzado",
        "Ranking y reseñas",
        "Recordatorios Email + WhatsApp",
        "Anticipos anti no-show",
      ],
    },
    {
      code: "enterprise",
      name: "Enterprise",
      priceCents: 149900,
      currency: "MXN",
      maxBarbers: 50,
      maxBranches: 10,
      maxReceptionists: 15,
      photoStorageGb: 20,
      featuresJson: [
        "Todo en Pro",
        "Multi-sucursal",
        "Soporte prioritario",
        "Auditoría extendida",
      ],
    },
  ];

  for (const plan of planRows) {
    await db.insert(saasPlans).values(plan).onConflictDoNothing();
  }

  const [proPlan] = await db.select().from(saasPlans).where(eq(saasPlans.code, "pro"));
  const [starterPlan] = await db.select().from(saasPlans).where(eq(saasPlans.code, "starter"));

  // Check if flagship tenant already exists (idempotent seed)
  const existingTenant = await db
    .select()
    .from(tenants)
    .where(eq(tenants.slug, "vorantheus-club"));

  if (existingTenant.length > 0) {
    console.log("[db:seed] Demo data already seeded. Skipping.");
    return;
  }

  // 3. Super Admin (with 2FA enabled; dev TOTP secret documented in README)
  const superAdminId = randomUUID();
  const [superAdmin] = await db
    .insert(users)
    .values({
      id:superAdminId,
      tenantId: null,
      email: "admin@vorantheus.com",
      passwordHash: hashPassword("Admin123!"),
      fullName: "Dirección Vorantheus",
      role: "SUPER_ADMIN",
      staffRole: "SUPER_ADMIN",
      isActive: true,
      totpEnabled: true,
      totpSecret: sealTotpSecret("JBSWY3DPEHPK3PXP",superAdminId),
    })
    .returning();

  // 4. Primary Tenant: Vorantheus Grooming Club
  const [tenant] = await db
    .insert(tenants)
    .values({
      slug: "vorantheus-club",
      name: "Vorantheus Grooming Club",
      tagline: "Precisión clásica, ritual contemporáneo.",
      phone: "+52 55 4120 8890",
      address: "Av. Presidente Masaryk 214, Polanco, CDMX",
      status: "ACTIVE",
      planId: proPlan?.id,
      currency: "MXN",
      locale: "es-MX",
      timezone: "America/Mexico_City",
      publicRankingsEnabled: true,
      depositRequired: false,
      depositPercent: 20,
    })
    .returning();

  const [primaryBranch] = await db
    .insert(branches)
    .values({
      tenantId: tenant.id,
      name: "Sucursal Polanco (Principal)",
      address: "Av. Presidente Masaryk 214, Polanco, CDMX",
      phone: "+52 55 4120 8890",
      isPrimary: true,
      isActive: true,
    })
    .returning();

  // Secondary tenant for multi-tenant isolation verification
  const [secondTenant] = await db
    .insert(tenants)
    .values({
      slug: "obsidian-cuts",
      name: "Obsidian Cuts Studio",
      tagline: "Barbería de autor en Roma Norte.",
      phone: "+52 55 9812 3340",
      address: "Calle Colima 168, Roma Norte, CDMX",
      status: "ACTIVE",
      planId: starterPlan?.id,
      currency: "MXN",
      locale: "es-MX",
      timezone: "America/Mexico_City",
      publicRankingsEnabled: true,
      depositRequired: true,
      depositPercent: 25,
    })
    .returning();

  await db.insert(branches).values({
    tenantId: secondTenant.id,
    name: "Sucursal Roma Norte",
    address: "Calle Colima 168, Roma Norte, CDMX",
    phone: "+52 55 9812 3340",
    isPrimary: true,
    isActive: true,
  });

  // 5. Tenant Users (Owner, Barbers, Client)
  const [ownerUser] = await db
    .insert(users)
    .values({
      tenantId: tenant.id,
      email: "owner@vorantheus.com",
      passwordHash: hashPassword("Owner123!"),
      fullName: "Sebastián Morales",
      role: "OWNER",
      isActive: true,
    })
    .returning();

  const [barberUser1, barberUser2, barberUser3] = await db
    .insert(users)
    .values([
      {
        tenantId: tenant.id,
        email: "mateo@vorantheus.com",
        passwordHash: hashPassword("Barber123!"),
        fullName: "Mateo Navarro",
        role: "BARBER",
        isActive: true,
      },
      {
        tenantId: tenant.id,
        email: "diego@vorantheus.com",
        passwordHash: hashPassword("Barber123!"),
        fullName: "Diego Herrera",
        role: "BARBER",
        isActive: true,
      },
      {
        tenantId: tenant.id,
        email: "julian@vorantheus.com",
        passwordHash: hashPassword("Barber123!"),
        fullName: "Julián Vega",
        role: "BARBER",
        isActive: true,
      },
    ])
    .returning();

  await db.insert(users).values({
    tenantId: tenant.id,
    email: "cliente@vorantheus.com",
    passwordHash: hashPassword("Client123!"),
    fullName: "Carlos Mendoza",
    role: "CLIENT",
    isActive: true,
  });

  // 6. Barbers
  const [barber1, barber2, barber3] = await db
    .insert(barbers)
    .values([
      {
        tenantId: tenant.id,
        branchId: primaryBranch.id,
        userId: barberUser1.id,
        displayName: "Mateo Navarro",
        specialty: "Skin Fade & Diseño de Barba",
        bio: "10 años perfeccionando degradados limpios y perfilado a navaja tradicional.",
        commissionRate: 45,
        isActive: true,
      },
      {
        tenantId: tenant.id,
        branchId: primaryBranch.id,
        userId: barberUser2.id,
        displayName: "Diego Herrera",
        specialty: "Tijera Clásica & Executive Cut",
        bio: "Especialista en cortes ejecutivos a tijera y ritual de toalla caliente.",
        commissionRate: 42,
        isActive: true,
      },
      {
        tenantId: tenant.id,
        branchId: primaryBranch.id,
        userId: barberUser3.id,
        displayName: "Julián Vega",
        specialty: "Freestyle, Crop & Colorimetría",
        bio: "Estilos modernos, texturizado con navaja y cuidado capilar.",
        commissionRate: 40,
        isActive: true,
      },
    ])
    .returning();

  // 7. Services
  const createdServices = await db
    .insert(services)
    .values([
      {
        tenantId: tenant.id,
        name: "Corte Signature Vorantheus",
        description: "Diagnóstico, corte a tijera o máquina, lavado revitalizante y styling.",
        category: "Cortes",
        durationMinutes: 45,
        priceCents: 45000,
      },
      {
        tenantId: tenant.id,
        name: "Skin Fade + Perfilado de Barba",
        description: "Degradado de alta precisión con alineado a navaja y aceite botánico.",
        category: "Combos",
        durationMinutes: 60,
        priceCents: 68000,
      },
      {
        tenantId: tenant.id,
        name: "Ritual Barba & Toalla Caliente",
        description: "Perfilado con navaja, vapor aromático, masaje facial y bálsamo.",
        category: "Barba",
        durationMinutes: 30,
        priceCents: 32000,
      },
      {
        tenantId: tenant.id,
        name: "Experiencia Imperial Completa",
        description: "Corte Signature, ritual de barba, mascarilla carbón activado y bebida de cortesía.",
        category: "Experiencias",
        durationMinutes: 90,
        priceCents: 98000,
      },
    ])
    .returning();

  // Assign all services to all 3 barbers
  for (const barber of [barber1, barber2, barber3]) {
    for (const svc of createdServices) {
      await db.insert(barberServices).values({
        tenantId: tenant.id,
        barberId: barber.id,
        serviceId: svc.id,
      });
    }
    // Schedule Mon-Sat 09:00-20:00, Sun off
    for (let day = 0; day <= 6; day++) {
      await db.insert(barberSchedules).values({
        tenantId: tenant.id,
        barberId: barber.id,
        dayOfWeek: day,
        startTime: "09:00",
        endTime: "20:00",
        isWorking: day !== 0,
      });
    }
  }

  // 8. Clients (CRM)
  const [client1, client2, client3] = await db
    .insert(clients)
    .values([
      {
        tenantId: tenant.id,
        fullName: "Carlos Mendoza",
        phone: "+525511223344",
        email: "cliente@vorantheus.com",
        notes: "Prefiere fade medio con acabado mate.",
        preferences: "Café espresso, sin loción mentolada.",
        visitsCount: 6,
        isFrequent: true,
        lastVisitAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
      },
      {
        tenantId: tenant.id,
        fullName: "Alejandro Ruiz",
        phone: "+525522334455",
        email: "alejandro.ruiz@example.com",
        notes: "Barba cerrada, rebajar solo contornos.",
        preferences: "Agua mineral fría.",
        visitsCount: 4,
        isFrequent: true,
        lastVisitAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
      },
      {
        tenantId: tenant.id,
        fullName: "Fernando Silva",
        phone: "+525533445566",
        email: "fernando.silva@example.com",
        notes: "Primera visita recomendada por Instagram.",
        preferences: "Corte clásico a tijera.",
        visitsCount: 1,
        isFrequent: false,
        lastVisitAt: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000),
      },
    ])
    .returning();

  // 9. Historical completed appointments + upcoming appointments + reviews
  const now = new Date();
  const daysAgo = (d: number, hour: number) => {
    const dt = new Date(now);
    dt.setUTCDate(dt.getUTCDate() - d);
    dt.setUTCHours(hour, 0, 0, 0);
    return dt;
  };
  const daysAhead = (d: number, hour: number) => {
    const dt = new Date(now);
    dt.setUTCDate(dt.getUTCDate() + d);
    dt.setUTCHours(hour, 0, 0, 0);
    return dt;
  };

  const completedSeeds = [
    {
      barber: barber1,
      client: client1,
      service: createdServices[1],
      start: daysAgo(2, 16),
      tipCents: 12000,
      rating: 5,
      comment: "El mejor skin fade de Polanco. Puntualidad impecable.",
    },
    {
      barber: barber1,
      client: client2,
      service: createdServices[3],
      start: daysAgo(4, 18),
      tipCents: 15000,
      rating: 5,
      comment: "Ritual de toalla caliente espectacular, súper recomendable.",
    },
    {
      barber: barber2,
      client: client3,
      service: createdServices[0],
      start: daysAgo(1, 17),
      tipCents: 8000,
      rating: 5,
      comment: "Corte ejecutivo exacto como lo pedí.",
    },
    {
      barber: barber2,
      client: client1,
      service: createdServices[2],
      start: daysAgo(10, 15),
      tipCents: 5000,
      rating: 4,
      comment: "Muy buena atención y ambiente.",
    },
    {
      barber: barber3,
      client: client2,
      service: createdServices[0],
      start: daysAgo(3, 19),
      tipCents: 6000,
      rating: 5,
      comment: "Excelente textura y acabado moderno.",
    },
  ];

  for (const item of completedSeeds) {
    const end = new Date(item.start.getTime() + item.service.durationMinutes * 60 * 1000);
    const [appt] = await db
      .insert(appointments)
      .values({
        tenantId: tenant.id,
        branchId: primaryBranch.id,
        barberId: item.barber.id,
        clientId: item.client.id,
        serviceId: item.service.id,
        startsAt: item.start,
        endsAt: end,
        status: "COMPLETED",
        priceCents: item.service.priceCents,
        tipCents: item.tipCents,
        depositCents: 0,
        depositStatus: "NOT_REQUIRED",
        manageToken: token("mng"),
        reviewToken: token("rev"),
      })
      .returning();

    await db.insert(reviews).values({
      tenantId: tenant.id,
      appointmentId: appt.id,
      barberId: item.barber.id,
      clientId: item.client.id,
      rating: item.rating,
      comment: item.comment,
      moderationStatus: "PUBLISHED",
    });
  }

  // Upcoming confirmed appointment
  const nextStart = daysAhead(1, 16);
  const nextEnd = new Date(nextStart.getTime() + createdServices[1].durationMinutes * 60 * 1000);
  await db.insert(appointments).values({
    tenantId: tenant.id,
    branchId: primaryBranch.id,
    barberId: barber1.id,
    clientId: client1.id,
    serviceId: createdServices[1].id,
    startsAt: nextStart,
    endsAt: nextEnd,
    status: "CONFIRMED",
    priceCents: createdServices[1].priceCents,
    tipCents: 0,
    depositCents: 0,
    depositStatus: "NOT_REQUIRED",
    manageToken: token("mng"),
    reviewToken: token("rev"),
    notes: "Cliente frecuente — preparar espresso.",
  });

  // 10. Initial audit log
  await db.insert(auditLogs).values({
    tenantId: tenant.id,
    actorUserId: superAdmin.id,
    action: "TENANT_PROVISIONED",
    entityType: "tenant",
    entityId: tenant.id,
    metadataJson: { slug: tenant.slug, ownerEmail: ownerUser.email },
  });

  console.log("[db:seed] Seed completed successfully.");
}

seed()
  .catch((err) => {
    console.error("[db:seed] failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end();
  });
