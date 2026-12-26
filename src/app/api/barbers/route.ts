import { validateTenantPermissions } from "@/lib/security/tenant-permissions";
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  barbers,
  barberSchedules,
  barberServices,
  branches,
  services,
  tenants,
  users,
} from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { hashPassword } from "@/lib/auth/password";
import { recordAuditLog } from "@/lib/audit";
import { commercialLimitMessage } from "@/modules/billing/plan-limits";
import { getTenantOpeningHours } from "@/modules/schedules/service";

const createBarberSchema = z.object({
  permissions: z.array(z.string()).max(20).optional(),
  displayName: z.string().min(2).max(120),
  specialty: z.string().min(2).max(160),
  bio: z.string().max(400).optional(),
  commissionRate: z.number().int().min(0).max(100).default(40),
  branchId: z.string().uuid().optional().nullable(),
  email: z.string().email().optional().or(z.literal("")),
  password: z.string().min(10).max(120).optional().or(z.literal("")),
});

function generateStrongTeamPassword(): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghjkmnpqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%*";
  const all = upper + lower + digits + symbols;
  const pick = (pool: string) => pool[randomBytes(1)[0] % pool.length];
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  for (let i = 0; i < 8; i++) chars.push(pick(all));
  return chars.sort(() => (randomBytes(1)[0] % 3) - 1).join("");
}

function getSaasLoginUrl(): string {
  const host = (process.env.SAAS_APP_HOST || process.env.APP_URL || "barber.vorantheus.com")
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  return `https://${host}/login`;
}

export async function GET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "directory");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const rows = await db
    .select({
      id: barbers.id,
      tenantId: barbers.tenantId,
      branchId: barbers.branchId,
      userId: users.id,
      displayName: barbers.displayName,
      avatarUrl: barbers.avatarUrl,
      specialty: barbers.specialty,
      bio: barbers.bio,
      commissionRate: barbers.commissionRate,
      isActive: barbers.isActive,
      createdAt: barbers.createdAt,
      email: users.email,
    })
    .from(barbers)
    .leftJoin(users, and(eq(barbers.userId, users.id), eq(barbers.tenantId, users.tenantId), eq(users.role, "BARBER")))
    .where(eq(barbers.tenantId, auth.session.tenantId));

  return NextResponse.json({
    barbers: rows.map((r) => ({
      ...r,
      email: r.email ?? null,
      hasAccount: Boolean(r.userId),
    })),
  });
}

export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = createBarberSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues.some((i) => /password/i.test(String(i.path[0]))) ? "La contraseña debe tener al menos 10 caracteres." : "Datos de barbero inválidos" }, { status: 400 });
  }

  if (parsed.data.permissions !== undefined && (auth.session.impersonatedByAdminId || !validateTenantPermissions("BARBER", parsed.data.permissions))) {
    return NextResponse.json({ error: "Permisos inválidos para el rol" }, { status: 400 });
  }

  const tenantId = auth.session.tenantId;
  const normalizedEmail = parsed.data.email?.trim().toLowerCase() || null;

  if (!normalizedEmail && parsed.data.permissions !== undefined) return NextResponse.json({ error: "Se requiere un correo para configurar permisos" }, { status: 400 });

  if (normalizedEmail) {
    const [existingUser] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);
    if (existingUser) {
      return NextResponse.json(
        { error: "Ese correo electrónico ya está registrado en el sistema." },
        { status: 409 },
      );
    }
  }

  let resolvedBranchId: string | null = null;
  if (parsed.data.branchId) {
    const [chosenBranch] = await db
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.id, parsed.data.branchId), eq(branches.tenantId, tenantId)))
      .limit(1);
    if (!chosenBranch) return NextResponse.json({ error: "Sucursal no encontrada" }, { status: 404 });
    resolvedBranchId = chosenBranch.id;
  }
  if (!resolvedBranchId) {
    const [primaryBranch] = await db
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.tenantId, tenantId), eq(branches.isPrimary, true)))
      .limit(1);
    resolvedBranchId = primaryBranch?.id ?? null;
  }

  const shopHours = await getTenantOpeningHours(tenantId);
  try {
  const { created, issuedPassword, createdUserId } = await db.transaction(async (tx) => {
  await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for("update");
  let createdUserId: string | null = null;
  let issuedPassword: string | null = null;

  if (normalizedEmail) {
    issuedPassword = parsed.data.password?.trim() || generateStrongTeamPassword();
    const [createdUser] = await tx
      .insert(users)
      .values({
        tenantId,
        email: normalizedEmail,
        passwordHash: hashPassword(issuedPassword),
        fullName: parsed.data.displayName.trim(),
        role: "BARBER",
        tenantPermissionsJson: parsed.data.permissions ?? null,
        isActive: true,
      })
      .returning({ id: users.id });
    createdUserId = createdUser.id;
  }

  const [created] = await tx
    .insert(barbers)
    .values({
      tenantId,
      branchId: resolvedBranchId,
      userId: createdUserId,
      displayName: parsed.data.displayName.trim(),
      specialty: parsed.data.specialty.trim(),
      bio: parsed.data.bio?.trim() || null,
      commissionRate: parsed.data.commissionRate,
      isActive: true,
    })
    .returning();

  // Default Mon-Sat schedule + link active services
  const tenantServices = await tx
    .select({ id: services.id })
    .from(services)
    .where(and(eq(services.tenantId, tenantId), eq(services.isActive, true)));

  for (const d of shopHours) {
    await tx.insert(barberSchedules).values({
      tenantId,
      barberId: created.id,
      dayOfWeek: d.dayOfWeek,
      startTime: d.openTime,
      endTime: d.closeTime,
      isWorking: d.isOpen,
    });
  }

  for (const svc of tenantServices) {
    await tx.insert(barberServices).values({
      tenantId,
      barberId: created.id,
      serviceId: svc.id,
    });
  }

  return { created, issuedPassword, createdUserId };
  });

  const [tenantRow] = await db
    .select({ name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  await recordAuditLog({
    tenantId,
    actorUserId: auth.session.sub,
    action: "BARBER_CREATED",
    entityType: "barber",
    entityId: created.id,
    metadata: {
      displayName: created.displayName,
      hasAccount: Boolean(createdUserId),
      email: normalizedEmail,
      permissions: parsed.data.permissions ?? null,
    },
  });

  return NextResponse.json(
    {
      barber: {
        ...created,
        email: normalizedEmail,
        hasAccount: Boolean(createdUserId),
      },
      credentialsPackage:
        normalizedEmail && issuedPassword
          ? {
              role: "BARBER",
              roleLabel: "Barbero",
              shopName: tenantRow?.name ?? "Barbería",
              fullName: created.displayName,
              email: normalizedEmail,
              password: issuedPassword,
              loginUrl: getSaasLoginUrl(),
              commissionRate: created.commissionRate,
              specialty: created.specialty,
            }
          : null,
    },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
  } catch (error) {
    const limit = commercialLimitMessage(error);
    return NextResponse.json({ error: limit ?? "No fue posible crear el barbero" }, { status: limit ? 403 : 500 });
  }
}
