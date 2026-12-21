// Tenant account capabilities are intentionally bounded by the existing role.
export const TENANT_PERMISSIONS = {
  agenda: "Consultar y gestionar citas",
  walkin: "Consultar y gestionar fila walk-in",
  waitlist: "Consultar y gestionar lista de espera",
  clients: "Consultar y editar CRM de clientes",
  pos: "Caja, ventas y fidelización POS",
  receipts: "Consultar y emitir tickets",
  inventory: "Consultar inventario",
  memberships: "Consultar y consumir membresías",
  giftcards: "Consultar y validar tarjetas de regalo",
  directory: "Consultar equipo, servicios, sucursales y horarios",
  blocks: "Bloquear mi agenda",
  earnings: "Consultar mis comisiones y ranking",
  portfolio: "Consultar y gestionar portafolio propio",
  push: "Probar mis notificaciones",
} as const;

export type TenantPermission = keyof typeof TENANT_PERMISSIONS;
export type EmployeeRole = "BARBER" | "RECEPTIONIST";
const ROLE_PERMISSIONS: Record<EmployeeRole, readonly TenantPermission[]> = {
  RECEPTIONIST: ["agenda", "walkin", "waitlist", "clients", "pos", "receipts", "inventory", "memberships", "giftcards", "directory"],
  BARBER: ["agenda", "walkin", "waitlist", "inventory", "giftcards", "directory", "blocks", "earnings", "portfolio", "push"],
};
export function isEmployeeRole(role: string): role is EmployeeRole {
  return role === "BARBER" || role === "RECEPTIONIST";
}
export function defaultTenantPermissions(role: EmployeeRole): TenantPermission[] {
  return [...ROLE_PERMISSIONS[role]];
}
const dependencies: Partial<Record<TenantPermission, TenantPermission[]>> = {
  pos: ["agenda", "clients", "inventory", "directory", "giftcards"],
  receipts: ["pos"],
  memberships: ["clients"],
  giftcards: ["directory"],
  blocks: ["agenda"],
};
export function validateTenantPermissions(role: EmployeeRole, value: unknown): value is TenantPermission[] {
  if (!Array.isArray(value) || value.length > ROLE_PERMISSIONS[role].length) return false;
  if (new Set(value).size !== value.length || !value.every(p => ROLE_PERMISSIONS[role].includes(p))) return false;
  return value.every(p => (dependencies[p as TenantPermission] ?? []).every(d => value.includes(d)));
}
export function effectiveTenantPermissions(role: EmployeeRole, stored: unknown): TenantPermission[] {
  if (stored === null) return defaultTenantPermissions(role);
  return validateTenantPermissions(role, stored) ? [...stored] : [];
}
export function toggleTenantPermission(role: EmployeeRole, selected: TenantPermission[], permission: TenantPermission): TenantPermission[] {
  const result = new Set(selected);
  function add(p: TenantPermission) {
    result.add(p);
    for (const d of dependencies[p] ?? []) add(d);
  }
  if (result.has(permission)) {
    result.delete(permission);
    let changed = true;
    while (changed) {
      changed = false;
      for (const p of result) if ((dependencies[p] ?? []).some(d => !result.has(d))) {
        result.delete(p); changed = true;
      }
    }
  } else add(permission);
  return defaultTenantPermissions(role).filter(p => result.has(p));
}
