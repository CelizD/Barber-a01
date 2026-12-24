import { observeRoute } from "@/lib/observability/route";
import { attachProtectionCookies, createSessionProtection, hashSessionProof } from "@/lib/auth/session-protection";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { and, eq, isNull, gt } from "drizzle-orm";
import { z } from "zod";
import { hasStaffPermission, resolveStaffRole } from "@/lib/security/staff-permissions";
import { db } from "@/db";
import { auditLogs, revokedSessions, tenants, users, userSessions } from "@/db/schema";
import { signSessionToken, verifySessionToken } from "@/lib/auth/jwt";
import { CHALLENGE_COOKIE_NAME, SESSION_COOKIE_NAME, getActiveImpersonationParent, retireSessionsInTx, sessionRequestMetadata } from "@/lib/auth/session";
import { SUPPORT_SECONDS, isJson, proofSchema, requestMatches, supportOrigins, verifyHandoff } from "@/lib/security/support-handoff";

const bodySchema = z.object({ grant: z.string().min(1).max(4096), verifier: proofSchema });
function headers(staff?: string): HeadersInit {
  return {
    "Cache-Control": "no-store",
    Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
    ...(staff ? {
      "Access-Control-Allow-Origin": staff, "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type",
    } : {}),
  };
}
function reply(body: object, status: number, staff?: string) {
  return NextResponse.json(body, { status, headers: headers(staff) });
}

export async function OPTIONS(request: Request) {
  const origins = supportOrigins();
  if (!origins || !requestMatches(request, origins.saas, origins.staff) ||
      request.headers.get("access-control-request-method") !== "POST" ||
      request.headers.get("access-control-request-headers")?.toLowerCase().trim() !== "content-type") {
    return reply({ error: "Origen no autorizado" }, 403);
  }
  return new NextResponse(null, { status: 204, headers: headers(origins.staff) });
}

async function handlePOST(request: Request) {
  const origins = supportOrigins();
  if (!origins) return reply({ error: "Acceso asistido no configurado" }, 503);
  if (!requestMatches(request, origins.saas, origins.staff)) return reply({ error: "Origen no autorizado" }, 403);
  const respond = (body: object, status: number) => reply(body, status, origins.staff);
  if (!isJson(request)) return respond({ error: "Se requiere JSON" }, 415);
  const jar = await cookies();
  if (jar.get(SESSION_COOKIE_NAME)?.value || jar.get(CHALLENGE_COOKIE_NAME)?.value) {
    return respond({ error: "Cierra primero la sesión del portal de barberías o usa un perfil de navegador separado." }, 409);
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return respond({ error: "Transferencia inválida" }, 400);
  const grant = await verifyHandoff(parsed.data.grant, parsed.data.verifier, origins);
  if (!grant) return respond({ error: "Transferencia inválida o expirada" }, 403);
  const parent = await getActiveImpersonationParent(grant.sub, grant.parentJti);
  if (!parent) return respond({ error: "La sesión Staff ya no está autorizada" }, 403);
  const [owner] = await db.select({ id: users.id, email: users.email, fullName: users.fullName, tenantId: users.tenantId })
    .from(users).innerJoin(tenants, eq(users.tenantId, tenants.id))
    .where(and(eq(users.id, grant.ownerId), eq(users.tenantId, grant.tenantId), eq(users.role, "OWNER"), eq(users.isActive, true), eq(tenants.status, "ACTIVE"))).limit(1);
  const [operator] = await db.select({ email: users.email }).from(users)
    .where(and(eq(users.id, grant.sub), eq(users.role, "SUPER_ADMIN"), eq(users.isActive, true), eq(users.totpEnabled, true), isNull(users.tenantId))).limit(1);
  if (!owner || !operator) return respond({ error: "Cuenta no disponible" }, 403);
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = Math.min(grant.parentExp, Math.floor(parent.getTime() / 1000), now + SUPPORT_SECONDS);
  if (expiresAt <= now || grant.exp <= now) return respond({ error: "Transferencia expirada" }, 403);
  const protection = createSessionProtection(request, true);
  const token = await signSessionToken({
    sub: owner.id, email: owner.email, fullName: owner.fullName, role: "OWNER",
    tenantId: owner.tenantId, twoFactorVerified: true,
    impersonatedByAdminId: grant.sub, impersonatedByAdminEmail: operator.email,
    impersonatedByAdminJti: grant.parentJti,
  }, expiresAt);
  const child = await verifySessionToken(token);
  if (!child?.jti) return respond({ error: "No se pudo crear la sesión temporal" }, 500);
  const childJti = child.jti;
  // The unique marker is consumed atomically with the child session and its audit entry.
  const consumed = await db.transaction(async (tx) => {
    // Lock original operator before touching the child. Re-login/logout and
    // administrative revocation serialize with this exchange.
    const [currentOperator] = await tx.select().from(users).where(eq(users.id, grant.sub)).for("update");
    const role = resolveStaffRole(currentOperator?.staffRole);
    if (!currentOperator?.isActive || currentOperator.role !== "SUPER_ADMIN" || currentOperator.tenantId !== null ||
        !currentOperator.totpEnabled || !role || !hasStaffPermission(role, "tenants:impersonate")) return "denied";
    const [currentParent] = await tx.select().from(userSessions)
      .where(and(eq(userSessions.jti, grant.parentJti), eq(userSessions.userId, grant.sub),
        eq(userSessions.sessionKind, "PRIMARY"), isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date()))).for("update");
    const [revoked] = await tx.select({ jti: revokedSessions.jti }).from(revokedSessions).where(eq(revokedSessions.jti, grant.parentJti));
    if (!currentParent || revoked || expiresAt > Math.floor(currentParent.expiresAt.getTime()/1000) ||
        Math.min(expiresAt, grant.exp) <= Date.now()/1000) return "denied";
    const [currentTenant] = await tx.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, grant.tenantId)).for("share");
    const [currentOwner] = await tx.select().from(users).where(eq(users.id, owner.id)).for("update");
    if (currentTenant?.status !== "ACTIVE" || !currentOwner?.isActive || currentOwner.role !== "OWNER" ||
        currentOwner.tenantId !== grant.tenantId || currentOwner.email !== owner.email) return "denied";
    const [marker] = await tx.insert(revokedSessions).values({
      jti: "support-handoff:" + grant.jti, userId: grant.sub, expiresAt: new Date(grant.exp * 1000),
    }).onConflictDoNothing().returning({ jti: revokedSessions.jti });
    if (!marker) return "replayed";
    const previous = await tx.update(userSessions).set({ revokedAt: new Date() })
      .where(and(eq(userSessions.parentJti, grant.parentJti), eq(userSessions.sessionKind, "SUPPORT"), isNull(userSessions.revokedAt)))
      .returning({ jti: userSessions.jti, userId: userSessions.userId, expiresAt: userSessions.expiresAt });
    await retireSessionsInTx(tx, previous);
    await tx.insert(userSessions).values({
      jti: childJti, userId: owner.id, expiresAt: new Date(expiresAt * 1000),
      sessionKind: "SUPPORT", parentJti: grant.parentJti, proofHash: hashSessionProof(protection.proof), ...sessionRequestMetadata(request),
    });
    await tx.insert(auditLogs).values({
      tenantId: owner.tenantId, actorUserId: grant.sub, action: "SUPPORT_IMPERSONATION_STARTED",
      entityType: "user", entityId: owner.id, metadataJson: { expiresAt: new Date(expiresAt * 1000).toISOString() },
    });
    return "issued";
  });
  if (consumed === "denied") return respond({ error: "Acceso asistido ya no autorizado" }, 403);
  if (consumed !== "issued") return respond({ error: "Transferencia ya utilizada" }, 409);
  const response = respond({ ok: true, expiresAt }, 200);
  response.cookies.set(SESSION_COOKIE_NAME, token, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: expiresAt - now });
  attachProtectionCookies(response, protection, expiresAt - now, true);
  return response;
}

export const POST = observeRoute("POST /api/auth/support/handoff", handlePOST);
