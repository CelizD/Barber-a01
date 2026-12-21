import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { tenants, users } from "@/db/schema";
import { attachSessionCookie, clearSessionCookies, getActiveImpersonationParent, getSession, recordUserSession, revokeSessionToken } from "@/lib/auth/session";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { signSessionToken, verifySessionToken } from "@/lib/auth/jwt";
import { recordAuditLog } from "@/lib/audit";
import { isStaffHostname } from "@/lib/security/hosts";

const startSchema = z.object({ tenantId: z.string().uuid() });
const SUPPORT_SESSION_SECONDS = 30 * 60;

export async function POST(request: Request) {
  const auth = await requireStaffPermission("tenants:impersonate");
  if ("error" in auth) return auth.error;
  const parsed = startSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "tenantId inválido" }, { status: 400 });

  // El host Staff no permite navegar a /dashboard/owner y las cookies son host-only.
  // No reemplazar una sesión Staff por una sesión que el navegador no podría usar.
  const requestHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host;
  if (isStaffHostname(requestHost) || isStaffHostname(new URL(request.url).host)) {
    return NextResponse.json({ error: "El acceso asistido entre dominios requiere una transferencia segura. Usa Vista 360 por ahora." }, { status: 409 });
  }

  const { jti, exp } = auth.session;
  const parentExpiry = jti ? await getActiveImpersonationParent(auth.session.sub, jti) : null;
  if (!jti || !exp || !parentExpiry) return NextResponse.json({ error: "Vuelve a iniciar sesión Staff con 2FA." }, { status: 403 });
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = Math.min(exp, Math.floor(parentExpiry.getTime() / 1000), now + SUPPORT_SESSION_SECONDS);
  if (expiresAt <= now) return NextResponse.json({ error: "Sesión Staff expirada" }, { status: 403 });

  const [targetOwner] = await db.select({ id: users.id, email: users.email, fullName: users.fullName, tenantId: users.tenantId })
    .from(users).innerJoin(tenants, eq(users.tenantId, tenants.id))
    .where(and(eq(users.tenantId, parsed.data.tenantId), eq(users.role, "OWNER"), eq(users.isActive, true), eq(tenants.status, "ACTIVE"))).limit(1);
  if (!targetOwner) return NextResponse.json({ error: "No se encontró un dueño activo para esta barbería" }, { status: 404 });

  const token = await signSessionToken({
    sub: targetOwner.id, email: targetOwner.email, fullName: targetOwner.fullName, role: "OWNER",
    tenantId: targetOwner.tenantId, twoFactorVerified: true,
    impersonatedByAdminId: auth.session.sub, impersonatedByAdminEmail: auth.session.email,
    impersonatedByAdminJti: jti,
  }, expiresAt);
  const child = await verifySessionToken(token);
  if (!child?.jti) return NextResponse.json({ error: "No se pudo crear la sesión temporal" }, { status: 500 });
  await recordUserSession({ jti: child.jti, userId: child.sub, request, exp: expiresAt });
  await recordAuditLog({
    tenantId: targetOwner.tenantId, actorUserId: auth.session.sub, action: "SUPPORT_IMPERSONATION_STARTED",
    entityType: "user", entityId: targetOwner.id, metadata: { expiresAt: new Date(expiresAt * 1000).toISOString() },
  });
  const res = NextResponse.json({ ok: true, redirectTo: "/dashboard/owner", expiresAt });
  attachSessionCookie(res, token, expiresAt - now);
  return res;
}

export async function DELETE() {
  const session = await getSession();
  if (!session?.impersonatedByAdminId || !session.jti) {
    return NextResponse.json({ error: "No hay sesión de soporte activa" }, { status: 400 });
  }
  await revokeSessionToken({ jti: session.jti, userId: session.sub, exp: session.exp });
  await recordAuditLog({
    tenantId: session.tenantId, actorUserId: session.impersonatedByAdminId, action: "SUPPORT_IMPERSONATION_ENDED",
    entityType: "user", entityId: session.sub,
  });
  // Nunca convertir un token de dueño en una sesión privilegiada: autenticar Staff otra vez.
  const res = NextResponse.json({ ok: true, redirectTo: "/login" });
  clearSessionCookies(res);
  return res;
}
