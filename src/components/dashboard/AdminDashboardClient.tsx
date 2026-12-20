"use client";

import { useState } from "react";
import Link from "next/link";
import { Building2, Globe, Plus, ShieldAlert } from "lucide-react";

interface TenantRow {
  id: string;
  slug: string;
  name: string;
  status: string;
  currency: string;
  timezone: string;
  createdAt: string;
}

interface AuditRow {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  createdAt: string;
}

interface Props {
  initialTenants: TenantRow[];
  initialGlobalSettings: {
    defaultCurrency: string;
    defaultLocale: string;
    defaultTimezone: string;
  };
  initialAuditLogs: AuditRow[];
}

export function AdminDashboardClient({
  initialTenants,
  initialGlobalSettings,
  initialAuditLogs,
}: Props) {
  const [tenants, setTenants] = useState(initialTenants);
  const [settings, setSettings] = useState(initialGlobalSettings);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  async function handleCreateTenant(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch("/api/admin/tenants", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, slug, ownerName, ownerEmail, planCode: "pro" }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFeedback(data.error ?? "No se pudo crear la barbería");
      return;
    }
    setTenants((prev) => [{ ...data.tenant, createdAt: new Date().toISOString() }, ...prev]);
    setName("");
    setSlug("");
    setOwnerName("");
    setOwnerEmail("");
    setFeedback(`Barbería "${data.tenant.name}" aprovisionada correctamente.`);
  }

  async function handleStatus(id: string, status: "ACTIVE" | "SUSPENDED" | "DELETED") {
    const res = await fetch(`/api/admin/tenants/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      setTenants((prev) => prev.map((t) => (t.id === id ? { ...t, status } : t)));
      setFeedback(`Estado del tenant actualizado a ${status}.`);
    }
  }

  async function handleSaveGlobal(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/admin/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    });
    if (res.ok) {
      setFeedback("Configuración global de moneda, idioma y zona horaria actualizada.");
    }
  }

  return (
    <div className="space-y-8">
      {feedback && (
        <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2.5 text-xs text-[#dfbe7a]">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 surface-card rounded-xl p-6">
          <div className="flex items-center gap-2 mb-4">
            <Building2 className="h-5 w-5 text-[#c9a45c]" />
            <h2 className="font-serif text-2xl font-semibold">Barberías / Tenants</h2>
          </div>

          <div className="space-y-3">
            {tenants.map((t) => (
              <div
                key={t.id}
                className="rounded-lg border border-white/[0.08] bg-[#0d0d11] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-[#f4f1ea]">{t.name}</span>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded border ${
                        t.status === "ACTIVE"
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                          : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                      }`}
                    >
                      {t.status}
                    </span>
                  </div>
                  <p className="text-xs text-[#a19d94] mt-0.5">
                    /b/{t.slug} · {t.currency} · {t.timezone}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <Link href={`/b/${t.slug}`} className="btn-ghost px-2.5 py-1 rounded text-xs">
                    Ver
                  </Link>
                  {t.status === "ACTIVE" ? (
                    <button
                      type="button"
                      onClick={() => handleStatus(t.id, "SUSPENDED")}
                      className="px-2.5 py-1 rounded text-xs border border-amber-500/30 text-amber-300 hover:bg-amber-500/10"
                    >
                      Suspender
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleStatus(t.id, "ACTIVE")}
                      className="px-2.5 py-1 rounded text-xs border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/10"
                    >
                      Reactivar
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        <div className="lg:col-span-5 space-y-6">
          <form onSubmit={handleCreateTenant} className="surface-card rounded-xl p-6 space-y-3.5">
            <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
              <Plus className="h-4 w-4 text-[#c9a45c]" />
              Crear nueva barbería
            </h3>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Nombre de la barbería"
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
            <input
              required
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
              placeholder="slug-url (ej. regia-barber)"
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
            <input
              required
              value={ownerName}
              onChange={(e) => setOwnerName(e.target.value)}
              placeholder="Nombre del dueño"
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
            <input
              required
              type="email"
              value={ownerEmail}
              onChange={(e) => setOwnerEmail(e.target.value)}
              placeholder="correo-dueno@ejemplo.com"
              className="input-dark w-full rounded-md px-3 py-2 text-sm"
            />
            <button type="submit" className="btn-gold w-full py-2.5 rounded-md text-sm">
              Aprovisionar tenant
            </button>
          </form>

          <form onSubmit={handleSaveGlobal} className="surface-card rounded-xl p-6 space-y-3.5">
            <h3 className="font-serif text-xl font-semibold flex items-center gap-2">
              <Globe className="h-4 w-4 text-[#c9a45c]" />
              Configuración Global SaaS
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#a19d94] mb-1">Moneda</label>
                <input
                  value={settings.defaultCurrency}
                  onChange={(e) =>
                    setSettings((prev) => ({ ...prev, defaultCurrency: e.target.value }))
                  }
                  className="input-dark w-full rounded-md px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[#a19d94] mb-1">Idioma</label>
                <input
                  value={settings.defaultLocale}
                  onChange={(e) =>
                    setSettings((prev) => ({ ...prev, defaultLocale: e.target.value }))
                  }
                  className="input-dark w-full rounded-md px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Zona horaria</label>
              <input
                value={settings.defaultTimezone}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, defaultTimezone: e.target.value }))
                }
                className="input-dark w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <button type="submit" className="btn-ghost w-full py-2 rounded-md text-xs font-medium">
              Guardar defaults globales
            </button>
          </form>
        </div>
      </div>

      <section className="surface-card rounded-xl p-6">
        <div className="flex items-center gap-2 mb-4">
          <ShieldAlert className="h-5 w-5 text-[#c9a45c]" />
          <h2 className="font-serif text-2xl font-semibold">Bitácora de Auditoría Reciente</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-[#a19d94] border-b border-white/[0.08]">
              <tr>
                <th className="py-2.5 px-3">Fecha</th>
                <th className="py-2.5 px-3">Acción</th>
                <th className="py-2.5 px-3">Entidad</th>
                <th className="py-2.5 px-3">Referencia</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {initialAuditLogs.map((log) => (
                <tr key={log.id}>
                  <td className="py-2.5 px-3 text-[#a19d94]">
                    {new Date(log.createdAt).toLocaleString("es-MX")}
                  </td>
                  <td className="py-2.5 px-3 font-medium text-[#dfbe7a]">{log.action}</td>
                  <td className="py-2.5 px-3">{log.entityType}</td>
                  <td className="py-2.5 px-3 font-mono text-[#a19d94]">{log.entityId ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
