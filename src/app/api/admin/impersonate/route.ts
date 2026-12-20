import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { attachSessionCookie, getSession, requireRole } from "@/lib/auth/session";
import { signSessionToken } from "@/lib/auth/jwt";
import { recordAuditLog } from "@/lib/audit";

const startSchema = z.object({
  tenantId: z.string().uuid(),
});

export async function POST(request: Request) {
  const auth = await requireRole(["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = startSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "tenantId inválido" }, { status: 400 });
  }

  const [targetOwner] = await db
    .select()
    .from(users)
    .where(and(eq(users.tenantId, parsed.data.tenantId), eq(users.role, "OWNER")))
    .limit(1);

  if (!targetOwner) {
    return NextResponse.json(
      { error: "No se encontró un dueño activo para esta barbería" },
      { status: 404 },
    );
  }

  const token = await signSessionToken({
    sub: targetOwner.id,
    email: targetOwner.email,
    fullName: targetOwner.fullName,
    role: "OWNER",
    tenantId: targetOwner.tenantId,
    twoFactorVerified: true,
    impersonatedByAdminId: auth.session.sub,
    impersonatedByAdminEmail: auth.session.email,
  });

  await recordAuditLog({
    tenantId: targetOwner.tenantId,
    actorUserId: auth.session.sub,
    action: "SUPPORT_IMPERSONATION_STARTED",
    entityType: "user",
    entityId: targetOwner.id,
    metadata: { targetEmail: targetOwner.email },
  });

  const res = NextResponse.json({ ok: true, redirectTo: "/dashboard/owner" });
  attachSessionCookie(res, token);
  return res;
}

export async function DELETE() {
  const session = await getSession();
  if (!session || !session.impersonatedByAdminId) {
    return NextResponse.json({ error: "No hay sesión de soporte activa" }, { status: 400 });
  }

  const [adminUser] = await db
    .select()
    .from(users)
    .where(eq(users.id, session.impersonatedByAdminId))
    .limit(1);

  if (!adminUser || adminUser.role !== "SUPER_ADMIN") {
    return NextResponse.json({ error: "Administrador original no válido" }, { status: 403 });
  }

  const token = await signSessionToken({
    sub: adminUser.id,
    email: adminUser.email,
    fullName: adminUser.fullName,
    role: "SUPER_ADMIN",
    tenantId: null,
    twoFactorVerified: true,
  });

  await recordAuditLog({
    tenantId: session.tenantId,
    actorUserId: adminUser.id,
    action: "SUPPORT_IMPERSONATION_ENDED",
    entityType: "user",
    entityId: session.sub,
    metadata: { restoredAdmin: adminUser.email },
  });

  const res = NextResponse.json({ ok: true, redirectTo: "/dashboard/admin" });
  attachSessionCookie(res, token);
  return res;
}
