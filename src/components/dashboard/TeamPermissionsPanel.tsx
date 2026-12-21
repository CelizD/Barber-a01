"use client";
import { useEffect, useState } from "react";
import { EmployeePermissionsPicker } from "./EmployeePermissionsPicker";
import type { EmployeeRole, TenantPermission } from "@/lib/security/tenant-permissions";

type Employee = { id: string; fullName: string; role: EmployeeRole; isActive: boolean; permissions: TenantPermission[]; customized: boolean };

export function TeamPermissionsPanel() {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [status, setStatus] = useState("Cargando cuentas…");
  const [saving, setSaving] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/team/permissions", { cache: "no-store", signal: controller.signal }).then(async res => {
      if (!res.ok) throw new Error("No se pudieron consultar las cuentas.");
      const data = await res.json();
      setEmployees(data.employees);
      setStatus(data.employees.length ? "" : "No hay cuentas de empleados.");
    }).catch(() => { if (!controller.signal.aborted) setStatus("No se pudieron consultar las cuentas."); });
    return () => controller.abort();
  }, []);
  async function save(employee: Employee) {
    setSaving(employee.id); setStatus("");
    try {
      const res = await fetch("/api/team/permissions", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: employee.id, permissions: employee.permissions }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "No fue posible guardar.");
      setEmployees(rows => rows.map(row => row.id === employee.id ? { ...row, permissions: data.permissions, customized: true } : row));
      setStatus("Permisos guardados. Se aplicarán en la siguiente solicitud del empleado.");
    } catch (error) { setStatus(error instanceof Error ? error.message : "No fue posible guardar."); }
    finally { setSaving(null); }
  }
  return <section className="surface-card rounded-xl p-5 space-y-4">
    <h2 className="text-xl font-semibold">Permisos del equipo</h2>
    <p className="text-sm text-[#a19d94]">Controla los módulos permitidos por cuenta. Las cuentas sin permisos personalizados conservan los accesos de su rol.</p>
    {status && <p role="status" className="text-sm text-[#e6c88a]">{status}</p>}
    {employees.map(employee => <article key={employee.id} className="rounded-xl border border-white/10 p-4 space-y-3">
      <div><h3 className="font-medium">{employee.fullName}</h3><p className="text-xs text-[#a19d94]">{employee.role === "BARBER" ? "Barbero" : "Recepción"} · {employee.isActive ? "Activa" : "Inactiva"} · {employee.customized ? "Personalizados" : "Predeterminados"}</p></div>
      <EmployeePermissionsPicker role={employee.role} value={employee.permissions} disabled={saving !== null} onChange={permissions => setEmployees(rows => rows.map(row => row.id === employee.id ? { ...row, permissions } : row))} />
      <button type="button" disabled={saving !== null} onClick={() => save(employee)} className="btn-gold rounded-lg px-4 py-2 text-sm disabled:opacity-50">{saving === employee.id ? "Guardando…" : "Guardar permisos"}</button>
    </article>)}
  </section>;
}
