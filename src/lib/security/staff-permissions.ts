import type { StaffRole } from "@/db/schema";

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
  | "loyalty:read"
  | "audit:read"
  | "settings:write"
  | "maintenance:write"
  | "support:read"
  | "support:write"
  | "infrastructure:read";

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
  "loyalty:read",
  "audit:read",
  "settings:write",
  "maintenance:write",
  "support:read",
  "support:write",
  "infrastructure:read",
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
    "loyalty:read",
    "audit:read",
    "settings:write",
    "support:read",
    "support:write",
    "infrastructure:read",
  ],
  SUPPORT: [
    "overview:read",
    "tenants:read",
    "tenants:impersonate",
    "support:read",
    "support:write",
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
    "loyalty:read",
    "audit:read",
    "infrastructure:read",
    "security:own",
    "security:sessions",
  ],
};

export function hasStaffPermission(role: StaffRole, permission: StaffPermission): boolean {
  return (
    Object.prototype.hasOwnProperty.call(STAFF_ROLE_PERMISSIONS, role) &&
    STAFF_ROLE_PERMISSIONS[role].includes(permission)
  );
}

export function resolveStaffRole(value: unknown): StaffRole | null {
  return typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(STAFF_ROLE_PERMISSIONS, value)
    ? (value as StaffRole)
    : null;
}

export const STAFF_REPORT_PERMISSIONS = {
  tenants: "tenants:read",
  subscriptions: "billing:read",
  invoices: "billing:read",
  vouchers: "vouchers:read",
  tickets: "support:read",
  affiliates: "vouchers:read",
  audit: "audit:read",
} as const satisfies Record<string, StaffPermission>;

export function permissionForStaffReport(dataset: string): StaffPermission | null {
  return Object.prototype.hasOwnProperty.call(STAFF_REPORT_PERMISSIONS, dataset)
    ? STAFF_REPORT_PERMISSIONS[dataset as keyof typeof STAFF_REPORT_PERMISSIONS]
    : null;
}
