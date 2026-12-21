import { NextResponse } from "next/server";
import { and, desc, eq, gte, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, users } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { isEmployeeRole, validateTenantPermissions } from "@/lib/security/tenant-permissions";

const filters = z.object({
  actor: z.string().uuid().optional(),
  action: z.string().regex(/^[A-Z0-9_]{1,80}$/).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  cursor: z.string().max(200).optional(),
});
const cursorSchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/), id: z.string().uuid() });

export async function GET(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  const { session } = auth;
  if (!session.tenantId || session.impersonatedByAdminId) {
    return NextResponse.json({ error: "Consulta reservada al dueño" }, { status: 403 });
  }
  const search = new URL(request.url).searchParams;
  const parsed = filters.safeParse(Object.fromEntries(search));
  if (!parsed.success) return NextResponse.json({ error: "Filtros inválidos" }, { status: 400 });
  const { actor, action, from, to, cursor } = parsed.data;
  if (from && to && new Date(from) >= new Date(to)) return NextResponse.json({ error: "Rango inválido" }, { status: 400 });
  let boundary: z.infer<typeof cursorSchema> | undefined;
  if (cursor) {
    try { boundary = cursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))); }
    catch { return NextResponse.json({ error: "Cursor inválido" }, { status: 400 }); }
  }
  if (boundary && !Number.isFinite(Date.parse(boundary.date))) return NextResponse.json({ error: "Cursor inválido" }, { status: 400 });
  const rows = await db.select({
    id: auditLogs.id,
    actorId: users.id,
    actorName: users.fullName,
    actorRole: users.role,
    action: auditLogs.action,
    entityType: auditLogs.entityType,
    entityId: auditLogs.entityId,
    metadata: auditLogs.metadataJson,
    createdAt: auditLogs.createdAt,
    cursorDate: sql<string>`to_char(${auditLogs.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  }).from(auditLogs)
    .leftJoin(users, and(eq(auditLogs.actorUserId, users.id), eq(users.tenantId, session.tenantId)))
    .where(and(eq(auditLogs.tenantId, session.tenantId),
      actor ? eq(auditLogs.actorUserId, actor) : undefined,
      action ? eq(auditLogs.action, action) : undefined,
      from ? gte(auditLogs.createdAt, new Date(from)) : undefined,
      to ? lt(auditLogs.createdAt, new Date(to)) : undefined,
      boundary ? or(sql`${auditLogs.createdAt} < ${boundary.date}::timestamptz`, and(sql`${auditLogs.createdAt} = ${boundary.date}::timestamptz`, lt(auditLogs.id, boundary.id))) : undefined,
    ))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id)).limit(101);
  const page = rows.slice(0, 100);
  const last = page.at(-1);
  return NextResponse.json({
    logs: page.map(({ metadata, cursorDate: _cursorDate, ...row }) => {
      void _cursorDate;
      // Never expose raw metadata, contact details, IPs, credentials or tokens.
      const role = metadata.role;
      const changes = row.action === "EMPLOYEE_PERMISSIONS_UPDATED" && typeof role === "string" && isEmployeeRole(role) &&
        validateTenantPermissions(role, metadata.before) && validateTenantPermissions(role, metadata.after)
        ? { before: metadata.before, after: metadata.after } : null;
      return { ...row, changes };
    }),
    nextCursor: rows.length > 100 && last ? Buffer.from(JSON.stringify({ date: last.cursorDate, id: last.id })).toString("base64url") : null,
  }, { headers: { "Cache-Control": "private, no-store" } });
}
