import { observeRoute } from "@/lib/observability/route";
import { SESSION_PROOF_COOKIE } from "@/lib/auth/session-protection";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, userSessions } from "@/db/schema";
import { verifySessionToken } from "@/lib/auth/jwt";
import { SESSION_COOKIE_NAME, retireSessionsInTx, canCloseRecordedSession } from "@/lib/auth/session";
import { requestMatches, supportOrigins } from "@/lib/security/support-handoff";

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function handlePOST(request: Request) {
  const origins = supportOrigins();
  if (!origins) return reply({ error: "Acceso asistido no configurado" }, 503);
  if (!requestMatches(request, origins.saas, origins.saas)) return reply({ error: "Origen no autorizado" }, 403);
  // Permit closing a signed assisted session even if its parent has just been revoked.
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE_NAME)?.value;
  const session = token ? await verifySessionToken(token) : null;
  if (!session?.impersonatedByAdminId || !session.impersonatedByAdminJti || session.role !== "OWNER" || !session.jti || !session.exp) {
    return reply({ error: "No hay sesión de soporte activa" }, 400);
  }
  if (!(await canCloseRecordedSession(session, jar.get(SESSION_PROOF_COOKIE)?.value))) return reply({ error: "Sesión no válida" }, 401);
  const jti = session.jti;
  await db.transaction(async (tx) => {
    const rows = await tx.update(userSessions).set({ revokedAt: new Date() })
      .where(and(eq(userSessions.jti, jti), eq(userSessions.userId, session.sub),
        eq(userSessions.sessionKind, "SUPPORT"), eq(userSessions.parentJti, session.impersonatedByAdminJti!), isNull(userSessions.revokedAt)))
      .returning({ jti: userSessions.jti, userId: userSessions.userId, expiresAt: userSessions.expiresAt });
    await retireSessionsInTx(tx, rows);
    if (rows.length) await tx.insert(auditLogs).values({
      tenantId: session.tenantId, actorUserId: session.impersonatedByAdminId,
      action: "SUPPORT_IMPERSONATION_ENDED", entityType: "user", entityId: session.sub,
    });
  });
  const response = reply({ ok: true, redirectTo: origins.staff + "/dashboard/admin" });
  response.cookies.set(SESSION_COOKIE_NAME, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  response.cookies.set(SESSION_PROOF_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}

export const POST = observeRoute("POST /api/auth/support/exit", handlePOST);
