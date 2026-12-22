import { NextResponse } from "next/server";
import { and, desc, eq, isNull, gt } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, userSessions } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { clearSessionCookies, lockPrimarySessionInTx, revokeOwnSessions } from "@/lib/auth/session";
import { hasStaffPermission, resolveStaffRole } from "@/lib/security/staff-permissions";

const deleteSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("single"), id: z.string().uuid().optional(), jti: z.string().min(6).max(96).optional() }),
  z.object({ mode: z.literal("all_others") }),
]);

export async function GET() {
  const auth = await requireStaffPermission("security:sessions");
  if ("error" in auth) return auth.error;

  const rows = await db
    .select()
    .from(userSessions)
    .where(eq(userSessions.userId, auth.session.sub))
    .orderBy(desc(userSessions.createdAt))
    .limit(30);

  return NextResponse.json({
    sessions: rows.map((s) => ({
      id: s.id,
      ipAddress: s.sessionKind === "PRIMARY" ? s.ipAddress : null,
      userAgent: s.sessionKind === "PRIMARY" ? s.userAgent : null,
      isTrusted: s.isTrusted,
      isCurrent: Boolean(auth.session.jti && s.jti === auth.session.jti),
      revokedAt: s.revokedAt ? s.revokedAt.toISOString() : null,
      expiresAt: s.expiresAt.toISOString(),
      lastSeenAt: s.lastSeenAt.toISOString(),
      createdAt: s.createdAt.toISOString(),
    })),
  }, { headers: { "Cache-Control": "no-store, private" } });
}

export async function DELETE(request: Request) {
  const auth = await requireStaffPermission("security:sessions");
  if ("error" in auth) return auth.error;

  const body = await request.json().catch(() => null);
  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success || (parsed.data.mode === "single" && (!!parsed.data.id === !!parsed.data.jti))) {
    return NextResponse.json({ error: "Acción de sesión inválida" }, { status: 400 });
  }

  const result = await revokeOwnSessions(auth.session, parsed.data.mode === "all_others" ? { allOthers: true } : { id: parsed.data.id, jti: parsed.data.jti });
  if (result.status !== 200) return NextResponse.json({ error: result.status === 404 ? "Sesión no encontrada" : "Sesión vencida" }, { status: result.status });
  const res = NextResponse.json({ ok: true, revokedCount: result.count, currentRevoked: result.current }, { headers: { "Cache-Control": "no-store" } });
  if (result.current) clearSessionCookies(res);
  return res;
}

const trustSchema = z.object({
  id: z.string().uuid(),
  isTrusted: z.boolean(),
});

export async function PATCH(request: Request) {
  const auth = await requireStaffPermission("security:sessions");
  if ("error" in auth) return auth.error;

  const body = await request.json().catch(() => null);
  const parsed = trustSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  }

  const result = await db.transaction(async tx => {
    const user = await lockPrimarySessionInTx(tx, auth.session);
    const role = resolveStaffRole(user?.staffRole);
    if (!user || !role || !hasStaffPermission(role, "security:sessions")) return 401;
    const [updated] = await tx.update(userSessions).set({ isTrusted: parsed.data.isTrusted })
      .where(and(eq(userSessions.id, parsed.data.id), eq(userSessions.userId, user.id),
        eq(userSessions.sessionKind, "PRIMARY"), isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date())))
      .returning({ id: userSessions.id });
    if (!updated) return 404;
    // This legacy annotation never authorizes, bypasses MFA, or prolongs a session.
    await tx.insert(auditLogs).values({ actorUserId: user.id,
      action: parsed.data.isTrusted ? "STAFF_DEVICE_TRUSTED" : "STAFF_DEVICE_UNTRUSTED",
      entityType: "user_session", entityId: updated.id });
    return 200;
  });
  return NextResponse.json(result === 200 ? { ok: true } : { error: "Sesión no disponible" }, { status: result, headers: { "Cache-Control": "no-store" } });
}
