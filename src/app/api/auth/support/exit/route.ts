import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, revokedSessions, userSessions } from "@/db/schema";
import { verifySessionToken } from "@/lib/auth/jwt";
import { SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { requestMatches, supportOrigins } from "@/lib/security/support-handoff";

function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const origins = supportOrigins();
  if (!origins) return reply({ error: "Acceso asistido no configurado" }, 503);
  if (!requestMatches(request, origins.saas, origins.saas)) return reply({ error: "Origen no autorizado" }, 403);
  // Permit closing a signed assisted session even if its parent has just been revoked.
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  const session = token ? await verifySessionToken(token) : null;
  if (!session?.impersonatedByAdminId || !session.impersonatedByAdminJti || session.role !== "OWNER" || !session.jti || !session.exp) {
    return reply({ error: "No hay sesión de soporte activa" }, 400);
  }
  const jti = session.jti;
  const expiresAt = new Date(session.exp * 1000);
  await db.transaction(async (tx) => {
    const [marker] = await tx.insert(revokedSessions).values({ jti, userId: session.sub, expiresAt })
      .onConflictDoNothing().returning({ jti: revokedSessions.jti });
    await tx.update(userSessions).set({ revokedAt: new Date() }).where(and(eq(userSessions.jti, jti), eq(userSessions.userId, session.sub)));
    if (marker) await tx.insert(auditLogs).values({
      tenantId: session.tenantId, actorUserId: session.impersonatedByAdminId,
      action: "SUPPORT_IMPERSONATION_ENDED", entityType: "user", entityId: session.sub,
    });
  });
  const response = reply({ ok: true, redirectTo: origins.staff + "/dashboard/admin" });
  response.cookies.set(SESSION_COOKIE_NAME, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}
