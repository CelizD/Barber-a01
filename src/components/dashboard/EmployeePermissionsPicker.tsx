"use client";

import { defaultTenantPermissions, TENANT_PERMISSIONS, toggleTenantPermission, type EmployeeRole, type TenantPermission } from "@/lib/security/tenant-permissions";

export function EmployeePermissionsPicker({ role, value, onChange, disabled = false }: { role: EmployeeRole; value: TenantPermission[]; onChange: (value: TenantPermission[]) => void; disabled?: boolean }) {
  return (
    <fieldset disabled={disabled} className="rounded-lg border border-white/10 p-3 space-y-2">
      <legend className="text-sm font-medium px-1">Permisos de acceso</legend>
      <p className="text-xs text-[#a19d94]">Selecciona los módulos autorizados. Caja requiere agenda, CRM, inventario, directorio y tarjetas de regalo; algunos módulos dependen de otros. Los permisos de propietario no se delegan.</p>
      <div className="flex gap-3 text-xs">
        <button type="button" className="text-[#e6c88a] underline" onClick={() => onChange(defaultTenantPermissions(role))}>Todos del rol</button>
        <button type="button" className="text-[#e6c88a] underline" onClick={() => onChange([])}>Ninguno</button>
      </div>
      <div className="grid sm:grid-cols-2 gap-2">
        {defaultTenantPermissions(role).map(permission => <label key={permission} className="flex gap-2 items-start text-xs">
          <input type="checkbox" className="accent-[#c9a45c]" checked={value.includes(permission)} onChange={() => onChange(toggleTenantPermission(role, value, permission))} />
          {TENANT_PERMISSIONS[permission]}
        </label>)}
      </div>
    </fieldset>
  );
}
