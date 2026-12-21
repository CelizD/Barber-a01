import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { userSessions } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { revokeAllUserSessions, revokeSessionToken } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit";

const deleteSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("single"), jti: z.string().min(6) }),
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
    currentJti: auth.session.jti ?? null,
    sessions: rows.map((s) => ({
      id: s.id,
      jti: s.jti,
      ipAddress: s.ipAddress,
      userAgent: s.userAgent,
      isTrusted: s.isTrusted,
      isCurrent: Boolean(auth.session.jti && s.jti === auth.session.jti),
      revokedAt: s.revokedAt ? s.revokedAt.toISOString() : null,
      lastSeenAt: s.lastSeenAt.toISOString(),
      createdAt: s.createdAt.toISOString(),
    })),
  });
}

export async function DELETE(request: Request) {
  const auth = await requireStaffPermission("security:sessions");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Acción de sesión inválida" }, { status: 400 });
  }

  if (parsed.data.mode === "all_others") {
    const count = await revokeAllUserSessions(auth.session.sub, auth.session.jti);
    await recordAuditLog({
      actorUserId: auth.session.sub,
      action: "STAFF_SESSIONS_REVOKED_ALL_OTHERS",
      entityType: "user",
      entityId: auth.session.sub,
      metadata: { revokedCount: count },
    });
    return NextResponse.json({ ok: true, revokedCount: count });
  }

  const [owned] = await db.select({ jti: userSessions.jti, expiresAt: userSessions.expiresAt })
    .from(userSessions)
    .where(and(eq(userSessions.jti, parsed.data.jti), eq(userSessions.userId, auth.session.sub)))
    .limit(1);
  if (!owned) return NextResponse.json({ error: "Sesión no encontrada" }, { status: 404 });
  await revokeSessionToken({ jti: owned.jti, userId: auth.session.sub, exp: Math.floor(owned.expiresAt.getTime() / 1000) });
  await recordAuditLog({
    actorUserId: auth.session.sub,
    action: "STAFF_SESSION_REVOKED",
    entityType: "user",
    entityId: auth.session.sub,
    metadata: { jti: parsed.data.jti },
  });
  return NextResponse.json({ ok: true, revokedCount: 1 });
}

const trustSchema = z.object({
  id: z.string().uuid(),
  isTrusted: z.boolean(),
});

export async function PATCH(request: Request) {
  const auth = await requireStaffPermission("security:sessions");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = trustSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  }

  const [updated] = await db
    .update(userSessions)
    .set({ isTrusted: parsed.data.isTrusted })
    .where(and(eq(userSessions.id, parsed.data.id), eq(userSessions.userId, auth.session.sub)))
    .returning({ id: userSessions.id });
  if (!updated) return NextResponse.json({ error: "Sesión no encontrada" }, { status: 404 });

  await recordAuditLog({
    actorUserId: auth.session.sub,
    action: parsed.data.isTrusted ? "STAFF_DEVICE_TRUSTED" : "STAFF_DEVICE_UNTRUSTED",
    entityType: "user_session",
    entityId: parsed.data.id,
  });

  return NextResponse.json({ ok: true });
}
