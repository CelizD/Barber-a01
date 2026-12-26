import { observeRoute } from "@/lib/observability/route";
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { branches, saasPlans, saasSubscriptions, tenants, users } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { hashPassword } from "@/lib/auth/password";
import { calculateCycleQuote, computeTrialEndDate } from "@/modules/billing/pricing";
import { recordAuditLog } from "@/lib/audit";

const createTenantSchema = z.object({
  name: z.string().min(2).max(140),
  slug: z
    .string()
    .min(3)
    .max(80)
    .regex(/^[a-z0-9-]+$/, "El slug solo permite minúsculas, números y guiones"),
  ownerName: z.string().min(2).max(140),
  ownerEmail: z.string().email(),
  ownerPassword: z.string().min(10).optional(),
  planCode: z.string().default("pro"),
  billingCycle: z.enum(["MONTHLY", "SEMIANNUAL", "ANNUAL"]).default("MONTHLY"),
  freeDays: z.number().int().min(0).max(365).default(7),
});

async function handleGET() {
  const auth = await requireStaffPermission("tenants:read");
  if ("error" in auth) return auth.error;

  const list = await db.select().from(tenants).orderBy(desc(tenants.createdAt));
  return NextResponse.json({ tenants: list });
}

async function handlePOST(request: Request) {
  const auth = await requireStaffPermission("tenants:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = createTenantSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Datos de barbería inválidos", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const [plan] = await db
    .select()
    .from(saasPlans)
    .where(and(eq(saasPlans.code, parsed.data.planCode), eq(saasPlans.signupAvailable, true)))
    .limit(1);

  if (!plan) return NextResponse.json({ error: "Plan comercial no disponible" }, { status: 400 });
  const plainPassword =
    parsed.data.ownerPassword?.trim() || `Vor#${randomBytes(6).toString("base64url")}9!`;
  const trialEndsAt = computeTrialEndDate(new Date(), parsed.data.freeDays, 0);
  const quote = calculateCycleQuote(plan.priceCents, parsed.data.billingCycle);
  const paidPeriodEnd = new Date();
  const day = paidPeriodEnd.getUTCDate();
  paidPeriodEnd.setUTCDate(1);
  paidPeriodEnd.setUTCMonth(paidPeriodEnd.getUTCMonth() + quote.months);
  const lastDay = new Date(Date.UTC(paidPeriodEnd.getUTCFullYear(), paidPeriodEnd.getUTCMonth() + 1, 0)).getUTCDate();
  paidPeriodEnd.setUTCDate(Math.min(day, lastDay));

  try {
    const created = await db.transaction(async (tx) => {
      const [tenant] = await tx
        .insert(tenants)
        .values({
          name: parsed.data.name.trim(),
          slug: parsed.data.slug.trim().toLowerCase(),
          planId: plan?.id ?? null,
          status: "ACTIVE",
        })
        .returning();

      await tx.insert(branches).values({
        tenantId: tenant.id,
        name: "Sucursal Principal",
        isPrimary: true,
        isActive: true,
      });

      await tx.insert(users).values({
        tenantId: tenant.id,
        email: parsed.data.ownerEmail.trim().toLowerCase(),
        passwordHash: hashPassword(plainPassword),
        fullName: parsed.data.ownerName.trim(),
        role: "OWNER",
        isActive: true,
      });

      if (plan) {
        await tx.insert(saasSubscriptions).values({
          tenantId: tenant.id,
          planId: plan.id,
          status: parsed.data.freeDays > 0 ? "TRIALING" : "ACTIVE",
          billingCycle: parsed.data.billingCycle,
          trialEndsAt: parsed.data.freeDays > 0 ? trialEndsAt : null,
          effectivePriceCents: quote?.billedTotalCents ?? plan.priceCents,
          currentPeriodStart: new Date(),
          currentPeriodEnd: parsed.data.freeDays > 0 ? trialEndsAt : paidPeriodEnd,
        });
      }

      return tenant;
    });

    await recordAuditLog({
      tenantId: created.id,
      actorUserId: auth.session.sub,
      action: "TENANT_CREATED",
      entityType: "tenant",
      entityId: created.id,
      metadata: {
        slug: created.slug,
        ownerEmail: parsed.data.ownerEmail,
        planCode: parsed.data.planCode,
        freeDays: parsed.data.freeDays,
      },
    });

    return NextResponse.json(
      {
        tenant: created,
        onboardingPackage: {
          shopName: created.name,
          slug: created.slug,
          ownerName: parsed.data.ownerName.trim(),
          ownerEmail: parsed.data.ownerEmail.trim().toLowerCase(),
          ownerPassword: plainPassword,
          planName: plan?.name ?? parsed.data.planCode,
          billingCycle: parsed.data.billingCycle,
          freeDays: parsed.data.freeDays,
          freeUntil: trialEndsAt.toISOString(),
          loginUrl: "https://barber.vorantheus.com/login",
          bookingUrl: `https://cita-barber.vorantheus.com/${created.slug}`,
        },
      },
      { status: 201 },
    );
  } catch {
    return NextResponse.json(
      { error: "No fue posible crear la barbería (slug o correo ya existente)" },
      { status: 409 },
    );
  }
}

export const GET = observeRoute("GET /api/admin/tenants", handleGET);

export const POST = observeRoute("POST /api/admin/tenants", handlePOST);
