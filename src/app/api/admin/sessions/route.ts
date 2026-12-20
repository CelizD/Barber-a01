import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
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

  await revokeSessionToken({
    jti: parsed.data.jti,
    userId: auth.session.sub,
  });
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

  await db
    .update(userSessions)
    .set({ isTrusted: parsed.data.isTrusted })
    .where(eq(userSessions.id, parsed.data.id));

  await recordAuditLog({
    actorUserId: auth.session.sub,
    action: parsed.data.isTrusted ? "STAFF_DEVICE_TRUSTED" : "STAFF_DEVICE_UNTRUSTED",
    entityType: "user_session",
    entityId: parsed.data.id,
  });

  return NextResponse.json({ ok: true });
}
