import type { SessionPayload } from "@/lib/auth/jwt";
import { NextResponse } from "next/server";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { userSessions } from "@/db/schema";
import { clearSessionCookies, getSession, revokeOwnSessions } from "@/lib/auth/session";

const reply = (body: object, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, private" } });

async function authenticate(): Promise<{ session: SessionPayload } | { error: NextResponse }> {
  const session = await getSession();
  if (!session) return { error: reply({ error: "Sesión vencida. Inicia sesión nuevamente." }, 401) };
  if (session.impersonatedByAdminId || session.impersonatedByAdminJti)
    return { error: reply({ error: "No disponible durante acceso asistido" }, 403) };
  return { session };
}

export async function GET() {
  const auth = await authenticate();
  if ("error" in auth) return auth.error;
  const session = auth.session;
  const rows = await db.select().from(userSessions).where(eq(userSessions.userId, session.sub))
    .orderBy(sql`CASE WHEN ${userSessions.jti} = ${session.jti} THEN 0 WHEN ${userSessions.revokedAt} IS NULL AND ${userSessions.expiresAt} > NOW() THEN 1 ELSE 2 END`,
      desc(userSessions.createdAt)).limit(30);
  const now = Date.now();
  return reply({ policy: "single_primary", sessions: rows.map(row => ({
    id: row.id,
    kind: row.sessionKind,
    current: row.jti === session.jti,
    recognized: row.sessionKind === "PRIMARY" && row.deviceRecognized,
    canForgetDevice: row.sessionKind === "PRIMARY" && !!row.deviceHash,
    status: row.revokedAt ? "revoked" : row.expiresAt.getTime() <= now ? "expired" : "active",
    userAgent: row.sessionKind === "PRIMARY" ? row.userAgent : null,
    ipAddress: row.sessionKind === "PRIMARY" ? row.ipAddress : null,
    createdAt: row.createdAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  })) });
}

const action = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("single"), id: z.string().uuid() }).strict(),
  z.object({ mode: z.literal("all_others") }).strict(),
]);
export async function DELETE(request: Request) {
  const auth = await authenticate();
  if ("error" in auth) return auth.error;
  const parsed = action.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply({ error: "Acción inválida" }, 400);
  const result = await revokeOwnSessions(auth.session, parsed.data.mode === "single" ? { id: parsed.data.id } : { allOthers: true });
  if (result.status !== 200) return reply({ error: result.status === 404 ? "Sesión no encontrada" : "Sesión vencida" }, result.status);
  const response = reply({ ok: true, revokedCount: result.count, currentRevoked: result.current });
  if (result.current) clearSessionCookies(response);
  return response;
}
