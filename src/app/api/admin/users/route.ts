import { sealTotpSecret } from "@/lib/auth/totp-storage";
import { randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { hashPassword } from "@/lib/auth/password";
import { generateTotpSecret } from "@/lib/auth/totp";
import { listAllUsersWithTenant, updateUserByAdmin } from "@/modules/admin/service";
import { recordAuditLog } from "@/lib/audit";

const patchUserSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(["OWNER", "RECEPTIONIST", "BARBER", "CLIENT"]).optional(),
  isActive: z.boolean().optional(),
});

const createStaffOperatorSchema = z.object({
  fullName: z.string().min(2).max(140),
  email: z.string().email(),
  staffRole: z.enum(["ADMIN", "SUPPORT", "BILLING", "SALES", "AUDITOR"]).default("SUPPORT"),
  password: z.string().min(10).optional(),
});

export async function GET() {
  const auth = await requireStaffPermission("users:read");
  if ("error" in auth) return auth.error;

  const list = await listAllUsersWithTenant();
  return NextResponse.json({ users: list });
}

export async function POST(request: Request) {
  const auth = await requireStaffPermission("users:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = createStaffOperatorSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos del operador Staff inválidos" }, { status: 400 });
  }

  const plainPassword =
    parsed.data.password?.trim() || `Staff#${randomBytes(6).toString("base64url")}9!`;
  const totpSecret = generateTotpSecret();
  const userId = randomUUID();

  try {
    const [created] = await db
      .insert(users)
      .values({
        id: userId,
        tenantId: null,
        email: parsed.data.email.trim().toLowerCase(),
        passwordHash: hashPassword(plainPassword),
        fullName: parsed.data.fullName.trim(),
        role: "SUPER_ADMIN",
        staffRole: parsed.data.staffRole,
        isActive: true,
        totpEnabled: true,
        totpSecret: sealTotpSecret(totpSecret, userId),
      })
      .returning();

    await recordAuditLog({
      actorUserId: auth.session.sub,
      action: "STAFF_OPERATOR_CREATED",
      entityType: "user",
      entityId: created.id,
      metadata: { email: created.email, staffRole: parsed.data.staffRole },
    });

    return NextResponse.json(
      {
        ok: true,
        user: {
          id: created.id,
          email: created.email,
          fullName: created.fullName,
          role: created.role,
          staffRole: created.staffRole,
          isActive: created.isActive,
          tenantName: null,
        },
        operatorPackage: {
          fullName: created.fullName,
          email: created.email,
          staffRole: parsed.data.staffRole,
          password: plainPassword,
          totpSecret,
          staffLoginUrl: "https://staff-barber.vorantheus.com",
        },
      },
      { status: 201 },
    );
  } catch {
    return NextResponse.json(
      { error: "Ya existe un usuario con ese correo electrónico." },
      { status: 409 },
    );
  }
}

export async function PATCH(request: Request) {
  const auth = await requireStaffPermission("users:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = patchUserSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de usuario inválidos" }, { status: 400 });
  }

  const [target] = await db.select({ role: users.role }).from(users).where(eq(users.id, parsed.data.userId)).limit(1);
  if (!target) return NextResponse.json({ error: "Usuario no encontrado" }, { status: 404 });
  if ((target.role === "SUPER_ADMIN" && parsed.data.role !== undefined) ||
      (parsed.data.userId === auth.session.sub && parsed.data.isActive === false)) {
    return NextResponse.json({ error: "Acción no permitida para cuenta Staff" }, { status: 403 });
  }
  try {
    const updated = await updateUserByAdmin({
      userId: parsed.data.userId,
      role: parsed.data.role,
      isActive: parsed.data.isActive,
      actorAdminId: auth.session.sub,
    });
    return NextResponse.json({ user: { id: updated.id, role: updated.role, staffRole: updated.staffRole, isActive: updated.isActive, email: updated.email, fullName: updated.fullName, tenantId: updated.tenantId } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error actualizando usuario";
    return NextResponse.json({ error: message }, { status: 404 });
  }
}
