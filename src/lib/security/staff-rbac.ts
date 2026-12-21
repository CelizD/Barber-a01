import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users, type StaffRole } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import type { SessionPayload } from "@/lib/auth/jwt";

import { hasStaffPermission, resolveStaffRole, type StaffPermission } from "./staff-permissions";
export { hasStaffPermission, STAFF_ROLE_PERMISSIONS, type StaffPermission } from "./staff-permissions";

export async function requireStaffPermission(
  permission: StaffPermission,
): Promise<
  { session: SessionPayload; staffRole: StaffRole } | { error: NextResponse }
> {
  const auth = await requireRole(["SUPER_ADMIN"]);
  if ("error" in auth) return auth;

  const [row] = await db
    .select({ staffRole: users.staffRole, isActive: users.isActive, role: users.role })
    .from(users)
    .where(eq(users.id, auth.session.sub))
    .limit(1);

  if (!row || !row.isActive || row.role !== "SUPER_ADMIN") {
    return {
      error: NextResponse.json({ error: "Operador Staff inactivo" }, { status: 403 }),
    };
  }

  const effectiveRole = resolveStaffRole(row.staffRole);
  if (!effectiveRole || !hasStaffPermission(effectiveRole, permission)) {
    return {
      error: NextResponse.json(
        { error: "Tu rol Staff no tiene permiso para esta acción." },
        { status: 403 },
      ),
    };
  }

  return { session: auth.session, staffRole: effectiveRole };
}
