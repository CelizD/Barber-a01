import { validatePortfolioImageUrl, PortfolioError } from "@/modules/portfolio/service";
import { validateTenantPermissions } from "@/lib/security/tenant-permissions";
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { barbers, branches, revokedSessions, tenants, users, userSessions } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { hashPassword } from "@/lib/auth/password";
import { commercialLimitMessage } from "@/modules/billing/plan-limits";
import { recordAuditLog } from "@/lib/audit";

const patchBarberSchema = z.object({
  permissions: z.array(z.string()).max(20).optional(),
  displayName: z.string().min(2).max(120).optional(),
  specialty: z.string().min(2).max(160).optional(),
  bio: z.string().max(400).optional().nullable(),
  avatarUrl: z.string().max(400_000).optional().nullable(),
  commissionRate: z.number().int().min(0).max(100).optional(),
  branchId: z.string().uuid().optional().nullable(),
  isActive: z.boolean().optional(),
  accountEmail: z.string().email().optional(),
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

// Update only the verified operator account and revoke its registered sessions in the same transaction.
async function updateLinkedBarberAccount(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], userId: string, tenantId: string, values: { passwordHash?: string; isActive?: boolean }, revoke: boolean): Promise<boolean> {
    const [updated] = await tx.update(users).set({ ...values, updatedAt: new Date() })
      .where(and(eq(users.id, userId), eq(users.tenantId, tenantId), eq(users.role, "BARBER")))
      .returning({ id: users.id });
    if (!updated) return false;
    if (revoke) {
      const active = await tx.update(userSessions).set({ revokedAt: new Date() })
        .where(and(eq(userSessions.userId, userId), isNull(userSessions.revokedAt)))
        .returning({ jti: userSessions.jti, expiresAt: userSessions.expiresAt });
      if (active.length) await tx.insert(revokedSessions).values(active.map((row) => ({
        jti: row.jti, userId, expiresAt: row.expiresAt,
      }))).onConflictDoNothing();
    }
    return true;
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const { id } = await context.params;
  const tenantId = auth.session.tenantId;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Barbero no encontrado" }, { status: 404 });
  const body = await request.json();
  const parsed = patchBarberSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues.some((i) => /password/i.test(String(i.path[0]))) ? "La contraseña debe tener al menos 10 caracteres." : "Datos de barbero inválidos" }, { status: 400 });
  }

  if (parsed.data.permissions !== undefined && (!parsed.data.accountEmail || auth.session.impersonatedByAdminId || !validateTenantPermissions("BARBER", parsed.data.permissions))) {
    return NextResponse.json({ error: "Permisos inválidos para crear acceso de barbero" }, { status: 400 });
  }

  if (parsed.data.avatarUrl) {
    try { parsed.data.avatarUrl = validatePortfolioImageUrl(parsed.data.avatarUrl); }
    catch (error) { if (error instanceof PortfolioError) return NextResponse.json({ error: error.message }, { status: 400 }); throw error; }
  }
  try {
  const result = await db.transaction(async (tx) => {
  await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for("update");
  const [existing] = await tx
    .select()
    .from(barbers)
    .where(and(eq(barbers.id, id), eq(barbers.tenantId, tenantId)))
    .limit(1);

  if (!existing) {
    return NextResponse.json({ error: "Barbero no encontrado" }, { status: 404 });
  }

  const { accountEmail, resetPassword, newPassword, permissions, ...barberFields } = parsed.data;
  if (barberFields.branchId) {
    const [branch] = await tx.select({ id: branches.id }).from(branches)
      .where(and(eq(branches.id, barberFields.branchId), eq(branches.tenantId, tenantId))).limit(1);
    if (!branch) return NextResponse.json({ error: "Sucursal no encontrada" }, { status: 404 });
  }
  let linkedUserId = existing.userId;
  let linkedEmail: string | null = null;
  let issuedPassword: string | null = null;

  if (existing.userId) {
    const [linkedUser] = await tx
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(and(eq(users.id, existing.userId), eq(users.tenantId, tenantId), eq(users.role, "BARBER")))
      .limit(1);
    if (!linkedUser) return NextResponse.json({ error: "La cuenta vinculada al barbero no es válida" }, { status: 409 });
    linkedEmail = linkedUser.email;
  }

  if (permissions !== undefined && existing.userId) return NextResponse.json({ error: "Edita permisos desde el panel de permisos" }, { status: 400 });

  // Create a login account for an existing barber that didn't have one
  if (accountEmail && !existing.userId) {
    const normalized = accountEmail.trim().toLowerCase();
    const [conflict] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, normalized))
      .limit(1);
    if (conflict) {
      return NextResponse.json(
        { error: "Ese correo ya está registrado por otro usuario." },
        { status: 409 },
      );
    }
    issuedPassword = newPassword?.trim() || generateStrongPassword();
    const [createdUser] = await tx
      .insert(users)
      .values({
        tenantId,
        email: normalized,
        passwordHash: hashPassword(issuedPassword),
        fullName: barberFields.displayName?.trim() || existing.displayName,
        role: "BARBER",
        tenantPermissionsJson: permissions ?? null,
        isActive: barberFields.isActive ?? existing.isActive,
      })
      .returning({ id: users.id, email: users.email });
    linkedUserId = createdUser.id;
    linkedEmail = createdUser.email;
  } else if (existing.userId && (resetPassword || newPassword)) {
    issuedPassword = newPassword?.trim() || generateStrongPassword();
    const success = await updateLinkedBarberAccount(tx, existing.userId, tenantId, { passwordHash: hashPassword(issuedPassword) }, true);
    if (!success) return NextResponse.json({ error: "La cuenta vinculada al barbero no es válida" }, { status: 409 });
  }

  if (linkedUserId && barberFields.isActive !== undefined) {
    const success = await updateLinkedBarberAccount(tx, linkedUserId, tenantId, { isActive: barberFields.isActive }, !barberFields.isActive);
    if (!success) return NextResponse.json({ error: "La cuenta vinculada al barbero no es válida" }, { status: 409 });
  }

  const updatePayload: Record<string, unknown> = { ...barberFields };
  if (linkedUserId !== existing.userId) {
    updatePayload.userId = linkedUserId;
  }

  const [updated] =
    Object.keys(updatePayload).length > 0
      ? await tx
          .update(barbers)
          .set(updatePayload)
          .where(and(eq(barbers.id, id), eq(barbers.tenantId, tenantId)))
          .returning()
      : [existing];

  return { updated, linkedEmail, issuedPassword, linkedUserId };
  });
  if (result instanceof NextResponse) return result;
  const { updated, linkedEmail, issuedPassword, linkedUserId } = result;

  const [tenantRow] = await db
    .select({ name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  await recordAuditLog({
    tenantId,
    actorUserId: auth.session.sub,
    action: issuedPassword ? "BARBER_CREDENTIALS_ISSUED" : "BARBER_UPDATED",
    entityType: "barber",
    entityId: updated.id,
    metadata: {
      isActive: updated.isActive,
      commissionRate: updated.commissionRate,
      hasAvatar: Boolean(updated.avatarUrl),
      hasAccount: Boolean(linkedUserId),
      permissions: parsed.data.permissions ?? null,
    },
  });

  return NextResponse.json({
    barber: {
      ...updated,
      email: linkedEmail,
      hasAccount: Boolean(linkedUserId),
    },
    credentialsPackage:
      issuedPassword && linkedEmail
        ? {
            role: "BARBER",
            roleLabel: "Barbero",
            shopName: tenantRow?.name ?? "Barbería",
            fullName: updated.displayName,
            email: linkedEmail,
            password: issuedPassword,
            loginUrl: getSaasLoginUrl(),
            commissionRate: updated.commissionRate,
            specialty: updated.specialty,
          }
        : null,
  }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const limit = commercialLimitMessage(error);
    return NextResponse.json({ error: limit ?? "No fue posible actualizar el barbero" }, { status: limit ? 403 : 500 });
  }
}
