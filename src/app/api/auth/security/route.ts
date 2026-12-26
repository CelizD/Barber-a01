import { NextResponse } from "next/server";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, userSessions } from "@/db/schema";
import { getSession, lockPrimarySessionInTx } from "@/lib/auth/session";

const actions = [
  "AUTH_DEVICE_NEW", "AUTH_DEVICE_RECOGNIZED", "AUTH_PROOF_REJECTED", "AUTH_LOGIN_THROTTLED",
  "AUTH_MFA_THROTTLED", "AUTH_DEVICE_FORGOTTEN", "AUTH_PASSWORD_CHANGED", "AUTH_PASSWORD_RESET",
  "AUTH_SESSIONS_REVOKED", "AUTH_LOGOUT",
] as const;
const reply = (body: object, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, private" } });

export async function GET() {
  const session = await getSession();
  if (!session) return reply({ error: "Sesión vencida" }, 401);
  if (session.impersonatedByAdminId || session.impersonatedByAdminJti) return reply({ error: "No disponible durante acceso asistido" }, 403);
  const rows = await db.select({ id: auditLogs.id, action: auditLogs.action, createdAt: auditLogs.createdAt })
    .from(auditLogs).where(and(eq(auditLogs.actorUserId, session.sub), eq(auditLogs.entityType, "user"),
      eq(auditLogs.entityId, session.sub), inArray(auditLogs.action, [...actions])))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id)).limit(30);
  return reply({ events: rows.map(row => ({ ...row, createdAt: row.createdAt.toISOString() })) });
}

export async function DELETE(request: Request) {
  const session = await getSession();
  if (!session) return reply({ error: "Sesión vencida" }, 401);
  if (session.impersonatedByAdminId || session.impersonatedByAdminJti) return reply({ error: "No disponible durante acceso asistido" }, 403);
  const parsed = z.object({ id: z.string().uuid() }).strict().safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply({ error: "Dispositivo inválido" }, 400);
  const status = await db.transaction(async tx => {
    const account = await lockPrimarySessionInTx(tx, session);
    if (!account) return 401;
    const [row] = await tx.select({ deviceHash: userSessions.deviceHash }).from(userSessions)
      .where(and(eq(userSessions.userId, account.id), eq(userSessions.id, parsed.data.id),
        eq(userSessions.sessionKind, "PRIMARY"))).limit(1);
    if (!row?.deviceHash) return 404;
    // Forget the whole browser lineage, not just one historical visit.
    await tx.update(userSessions).set({ deviceHash: null })
      .where(and(eq(userSessions.userId, account.id), eq(userSessions.deviceHash, row.deviceHash)));
    await tx.insert(auditLogs).values({ tenantId: account.tenantId, actorUserId: account.id,
      action: "AUTH_DEVICE_FORGOTTEN", entityType: "user", entityId: account.id });
    return 200;
  });
  return status === 200 ? reply({ ok: true }) : reply({ error: status === 404 ? "Dispositivo no disponible" : "Sesión vencida" }, status);
}
