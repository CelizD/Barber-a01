import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users, type StaffRole } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import type { SessionPayload } from "@/lib/auth/jwt";

export type StaffPermission =
  | "overview:read"
  | "tenants:read"
  | "tenants:write"
  | "tenants:impersonate"
  | "billing:read"
  | "billing:write"
  | "vouchers:read"
  | "vouchers:write"
  | "feature_flags:write"
  | "announcements:write"
  | "users:read"
  | "users:write"
  | "security:own"
  | "security:sessions"
  | "audit:read"
  | "settings:write"
  | "maintenance:write";

const ALL_PERMISSIONS: StaffPermission[] = [
  "overview:read",
  "tenants:read",
  "tenants:write",
  "tenants:impersonate",
  "billing:read",
  "billing:write",
  "vouchers:read",
  "vouchers:write",
  "feature_flags:write",
  "announcements:write",
  "users:read",
  "users:write",
  "security:own",
  "security:sessions",
  "audit:read",
  "settings:write",
  "maintenance:write",
];

export const STAFF_ROLE_PERMISSIONS: Record<StaffRole, StaffPermission[]> = {
  SUPER_ADMIN: ALL_PERMISSIONS,
  ADMIN: [
    "overview:read",
    "tenants:read",
    "tenants:write",
    "tenants:impersonate",
    "billing:read",
    "billing:write",
    "vouchers:read",
    "vouchers:write",
    "feature_flags:write",
    "announcements:write",
    "users:read",
    "security:own",
    "security:sessions",
    "audit:read",
    "settings:write",
  ],
  SUPPORT: [
    "overview:read",
    "tenants:read",
    "tenants:impersonate",
    "announcements:write",
    "security:own",
    "security:sessions",
  ],
  BILLING: [
    "overview:read",
    "tenants:read",
    "billing:read",
    "billing:write",
    "vouchers:read",
    "security:own",
    "security:sessions",
  ],
  SALES: [
    "overview:read",
    "tenants:read",
    "vouchers:read",
    "vouchers:write",
    "security:own",
    "security:sessions",
  ],
  AUDITOR: [
    "overview:read",
    "tenants:read",
    "billing:read",
    "vouchers:read",
    "users:read",
    "audit:read",
    "security:own",
    "security:sessions",
  ],
};

export function hasStaffPermission(role: StaffRole, permission: StaffPermission): boolean {
  return STAFF_ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export async function requireStaffPermission(
  permission: StaffPermission,
): Promise<
  { session: SessionPayload; staffRole: StaffRole } | { error: NextResponse }
> {
  const auth = await requireRole(["SUPER_ADMIN"]);
  if ("error" in auth) return auth;

  const [row] = await db
    .select({ staffRole: users.staffRole, isActive: users.isActive })
    .from(users)
    .where(eq(users.id, auth.session.sub))
    .limit(1);

  if (!row || !row.isActive) {
    return {
      error: NextResponse.json({ error: "Operador Staff inactivo" }, { status: 403 }),
    };
  }

  const effectiveRole: StaffRole = row.staffRole ?? "SUPER_ADMIN";
  if (!hasStaffPermission(effectiveRole, permission)) {
    return {
      error: NextResponse.json(
        { error: `Tu rol Staff (${effectiveRole}) no tiene permiso para esta acción.` },
        { status: 403 },
      ),
    };
  }

  return { session: auth.session, staffRole: effectiveRole };
}
