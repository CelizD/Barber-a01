import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, users } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { effectiveTenantPermissions, isEmployeeRole, validateTenantPermissions } from "@/lib/security/tenant-permissions";

const selection = { id: users.id, fullName: users.fullName, role: users.role, isActive: users.isActive, policy: users.tenantPermissionsJson };
const schema = z.object({ id: z.string().uuid(), permissions: z.array(z.string()).max(20) }).strict();

export async function GET() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  const { session } = auth;
  if (!session.tenantId || session.impersonatedByAdminId) return NextResponse.json({ error: "Solo el propietario puede gestionar permisos" }, { status: 403 });
  const rows = await db.select(selection).from(users).where(and(eq(users.tenantId, session.tenantId), inArray(users.role, ["BARBER", "RECEPTIONIST"])));
  return NextResponse.json({ employees: rows.flatMap(({ policy, ...row }) => isEmployeeRole(row.role) ? [{ ...row, permissions: effectiveTenantPermissions(row.role, policy), customized: policy !== null }] : []) }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PATCH(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  const { session } = auth;
  const tenantId = session.tenantId;
  if (!tenantId || session.impersonatedByAdminId) return NextResponse.json({ error: "Solo el propietario puede gestionar permisos" }, { status: 403 });
  if (!hasSameRequestOrigin(request)) return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  return db.transaction(async tx => {
    const scope = and(eq(users.id, parsed.data.id), eq(users.tenantId, tenantId), inArray(users.role, ["BARBER", "RECEPTIONIST"]));
    const [row] = await tx.select(selection).from(users).where(scope).for("update");
    if (!row || !isEmployeeRole(row.role)) return NextResponse.json({ error: "Cuenta no encontrada" }, { status: 404 });
    if (!validateTenantPermissions(row.role, parsed.data.permissions)) return NextResponse.json({ error: "Selección inválida para el rol o faltan permisos necesarios" }, { status: 400 });
    await tx.update(users).set({ tenantPermissionsJson: parsed.data.permissions, updatedAt: new Date() }).where(scope);
    await tx.insert(auditLogs).values({ tenantId, actorUserId: session.sub, action: "EMPLOYEE_PERMISSIONS_UPDATED", entityType: "user", entityId: row.id, metadataJson: { before: effectiveTenantPermissions(row.role, row.policy), after: parsed.data.permissions, role: row.role } });
    return NextResponse.json({ permissions: parsed.data.permissions });
  });
}
