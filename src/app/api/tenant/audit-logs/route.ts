import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, users } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";

export async function GET() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  const { session } = auth;
  if (!session.tenantId || session.impersonatedByAdminId) {
    return NextResponse.json({ error: "Consulta reservada al dueño" }, { status: 403 });
  }
  const rows = await db.select({
    id: auditLogs.id,
    actorName: users.fullName,
    action: auditLogs.action,
    entityType: auditLogs.entityType,
    createdAt: auditLogs.createdAt,
  }).from(auditLogs)
    .leftJoin(users, and(eq(auditLogs.actorUserId, users.id), eq(users.tenantId, session.tenantId)))
    .where(eq(auditLogs.tenantId, session.tenantId))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id)).limit(100);
  // Raw metadata and IP addresses may contain private data or secrets.
  return NextResponse.json({ logs: rows }, { headers: { "Cache-Control": "private, no-store" } });
}
