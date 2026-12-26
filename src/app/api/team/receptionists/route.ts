import { observeRoute } from "@/lib/observability/route";
import { validateTenantPermissions } from "@/lib/security/tenant-permissions";
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { tenants, users } from "@/db/schema";
import { requireRole, revokeUserSessionsInTx } from "@/lib/auth/session";
import { hashPassword } from "@/lib/auth/password";
import { commercialLimitMessage } from "@/modules/billing/plan-limits";
import { recordAuditLog } from "@/lib/audit";

const createReceptionistSchema = z.object({
  permissions: z.array(z.string()).max(20).optional(),
  fullName: z.string().min(2).max(140),
  email: z.string().email(),
  password: z.string().min(10).max(120).optional().or(z.literal("")),
});

const patchReceptionistSchema = z.object({
  id: z.string().uuid(),
  fullName: z.string().min(2).max(140).optional(),
  isActive: z.boolean().optional(),
  resetPassword: z.boolean().optional(),
  newPassword: z.string().min(10).max(120).optional(),
});

function generateStrongPassword(): string {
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

async function handleGET() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const rows = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      email: users.email,
      isActive: users.isActive,
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(and(eq(users.tenantId, auth.session.tenantId), eq(users.role, "RECEPTIONIST")))
    .orderBy(desc(users.createdAt));

  return NextResponse.json({
    receptionists: rows.map((r) => ({
      ...r,
      lastLoginAt: r.lastLoginAt ? r.lastLoginAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
    })),
  });
}

async function handlePOST(request: Request) {
  try {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = createReceptionistSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues.some((i) => /password/i.test(String(i.path[0]))) ? "La contraseña debe tener al menos 10 caracteres." : "Datos de recepcionista inválidos" }, { status: 400 });
  }

  if (parsed.data.permissions !== undefined && (auth.session.impersonatedByAdminId || !validateTenantPermissions("RECEPTIONIST", parsed.data.permissions))) {
    return NextResponse.json({ error: "Permisos inválidos para el rol" }, { status: 400 });
  }

  const tenantId = auth.session.tenantId;
  const normalizedEmail = parsed.data.email.trim().toLowerCase();

  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);
  if (existing) {
    return NextResponse.json(
      { error: "Ese correo electrónico ya está registrado en el sistema." },
      { status: 409 },
    );
  }

  const plainPassword = parsed.data.password?.trim() || generateStrongPassword();
  const [created] = await db
    .insert(users)
    .values({
      tenantId,
      email: normalizedEmail,
      passwordHash: hashPassword(plainPassword),
      fullName: parsed.data.fullName.trim(),
      role: "RECEPTIONIST",
      tenantPermissionsJson: parsed.data.permissions ?? null,
      isActive: true,
    })
    .returning({
      id: users.id,
      fullName: users.fullName,
      email: users.email,
      isActive: users.isActive,
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
    });

  const [tenantRow] = await db
    .select({ name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  await recordAuditLog({
    tenantId,
    actorUserId: auth.session.sub,
    action: "RECEPTIONIST_CREATED",
    entityType: "user",
    entityId: created.id,
    metadata: { permissions: parsed.data.permissions ?? null },
  });

  return NextResponse.json(
    {
      receptionist: {
        ...created,
        lastLoginAt: null,
        createdAt: created.createdAt.toISOString(),
      },
      credentialsPackage: {
        role: "RECEPTIONIST",
        roleLabel: "Recepción",
        shopName: tenantRow?.name ?? "Barbería",
        fullName: created.fullName,
        email: created.email,
        password: plainPassword,
        loginUrl: getSaasLoginUrl(),
      },
    },
    { status: 201 },
  );
  } catch (error) {
    const limit = commercialLimitMessage(error);
    if (limit) return NextResponse.json({ error: limit }, { status: 403 });

    return NextResponse.json({ error: "No se pudo crear la cuenta de recepción. Verifica las migraciones de base de datos y los datos enviados." }, { status: 500 });
  }
}

async function handlePATCH(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = patchReceptionistSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues.some((i) => /password/i.test(String(i.path[0]))) ? "La contraseña debe tener al menos 10 caracteres." : "Datos inválidos" }, { status: 400 });
  }

  const tenantId = auth.session.tenantId;
  const [existing] = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      email: users.email,
      isActive: users.isActive,
    })
    .from(users)
    .where(
      and(
        eq(users.id, parsed.data.id),
        eq(users.tenantId, tenantId),
        eq(users.role, "RECEPTIONIST"),
      ),
    )
    .limit(1);

  if (!existing) {
    return NextResponse.json({ error: "Recepcionista no encontrado" }, { status: 404 });
  }

  const updateFields: Record<string, unknown> = { updatedAt: new Date() };
  if (parsed.data.fullName !== undefined) updateFields.fullName = parsed.data.fullName.trim();
  if (parsed.data.isActive !== undefined) updateFields.isActive = parsed.data.isActive;

  let issuedPassword: string | null = null;
  if (parsed.data.resetPassword || parsed.data.newPassword) {
    issuedPassword = parsed.data.newPassword?.trim() || generateStrongPassword();
    updateFields.passwordHash = hashPassword(issuedPassword);
  }

  try {
  const updated = await db.transaction(async tx => {
    const [row] = await tx
    .update(users)
    .set(updateFields)
    .where(and(eq(users.id, existing.id), eq(users.tenantId, tenantId), eq(users.role, "RECEPTIONIST")))
    .returning({
      id: users.id,
      fullName: users.fullName,
      email: users.email,
      isActive: users.isActive,
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
    });

    if (row && (issuedPassword || parsed.data.isActive === false)) await revokeUserSessionsInTx(tx, row.id);
    return row;
  });
  if (!updated) return NextResponse.json({ error: "Recepcionista no encontrado" }, { status: 404 });

  const [tenantRow] = await db
    .select({ name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  await recordAuditLog({
    tenantId,
    actorUserId: auth.session.sub,
    action: issuedPassword ? "RECEPTIONIST_PASSWORD_RESET" : "RECEPTIONIST_UPDATED",
    entityType: "user",
    entityId: updated.id,
    metadata: { isActive: updated.isActive },
  });

  return NextResponse.json({
    receptionist: {
      ...updated,
      lastLoginAt: updated.lastLoginAt ? updated.lastLoginAt.toISOString() : null,
      createdAt: updated.createdAt.toISOString(),
    },
    credentialsPackage: issuedPassword
      ? {
          role: "RECEPTIONIST",
          roleLabel: "Recepción",
          shopName: tenantRow?.name ?? "Barbería",
          fullName: updated.fullName,
          email: updated.email,
          password: issuedPassword,
          loginUrl: getSaasLoginUrl(),
        }
      : null,
  });
  } catch (error) {
    const limit = commercialLimitMessage(error);
    return NextResponse.json({ error: limit ?? "No fue posible actualizar la cuenta" }, { status: limit ? 403 : 500 });
  }
}

export const GET = observeRoute("GET /api/team/receptionists", handleGET);

export const POST = observeRoute("POST /api/team/receptionists", handlePOST);

export const PATCH = observeRoute("PATCH /api/team/receptionists", handlePATCH);
