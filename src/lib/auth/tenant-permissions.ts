import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import type { SessionPayload } from "./jwt";
import { effectiveTenantPermissions, isEmployeeRole, type TenantPermission } from "@/lib/security/tenant-permissions";

export async function getEmployeePermissions(session: SessionPayload): Promise<TenantPermission[]> {
  if (!session.tenantId || !isEmployeeRole(session.role)) return [];
  const [row] = await db.select({ policy: users.tenantPermissionsJson }).from(users)
    .where(and(eq(users.id, session.sub), eq(users.tenantId, session.tenantId), eq(users.role, session.role), eq(users.isActive, true))).limit(1);
  return row ? effectiveTenantPermissions(session.role, row.policy) : [];
}
