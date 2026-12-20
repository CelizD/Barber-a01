"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Activity,
  BarChart3,
  BookOpen,
  Building2,
  CreditCard,
  Database,
  Eye,
  FileSpreadsheet,
  Gift,
  Globe,
  Handshake,
  Headphones,
  KeyRound,
  Mail,
  MessageSquare,
  Plus,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Users,
} from "lucide-react";
import { formatCurrency } from "@/lib/format";
import type { GlobalSaasMetrics } from "@/modules/admin/service";
import { AdminTwoFactorPanel } from "./AdminTwoFactorPanel";
import { StaffVouchersPanel } from "./StaffVouchersPanel";
import { StaffFeatureFlagsPanel } from "./StaffFeatureFlagsPanel";
import { StaffInfrastructurePanel } from "./StaffInfrastructurePanel";
import { StaffTenant360Modal } from "./StaffTenant360Modal";
import { StaffSupportPanel } from "./StaffSupportPanel";
import { StaffTemplatesPanel } from "./StaffTemplatesPanel";
import { StaffAffiliatesPanel } from "./StaffAffiliatesPanel";
import { StaffReportsPanel } from "./StaffReportsPanel";
import { StaffObservabilityPanel } from "./StaffObservabilityPanel";
import { StaffApiKeysPanel } from "./StaffApiKeysPanel";
import { StaffBackupsReleasesPanel } from "./StaffBackupsReleasesPanel";
import { useDashboardMobileNav } from "./DashboardShell";

interface TenantRow {
  id: string;
  slug: string;
  name: string;
  status: string;
  currency: string;
  timezone: string;
  createdAt: string;
}

interface UserRow {
  id: string;
  email: string;
  fullName: string;
  role: string;
  isActive: boolean;
  tenantName: string | null;
}

interface PlanRow {
  id: string;
  code: string;
  name: string;
  priceCents: number;
  currency: string;
  maxBranches: number;
}

interface SubscriptionRow {
  id: string;
  tenantId: string;
  tenantName: string;
  planCode: string;
  planName: string;
  priceCents: number;
  maxBranches: number;
  status: string;
}

interface InvoiceRow {
  id: string;
  invoiceNumber: string;
  tenantName: string;
  amountCents: number;
  currency: string;
  status: string;
  periodLabel: string;
  issuedAt: string;
}

interface AuditRow {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  createdAt: string;
}

interface Props {
  metrics: GlobalSaasMetrics;
  initialTenants: TenantRow[];
  initialUsers: UserRow[];
  initialPlans: PlanRow[];
  initialSubscriptions: SubscriptionRow[];
  initialInvoices: InvoiceRow[];
  initialGlobalSettings: {
    defaultCurrency: string;
    defaultLocale: string;
    defaultTimezone: string;
  };
  initialAuditLogs: AuditRow[];
}

type AdminTab =
  | "overview"
  | "tenants"
  | "billing"
  | "feature_flags"
  | "vouchers"
  | "affiliates"
  | "reports"
  | "support"
  | "kb"
  | "templates"
  | "observability"
  | "backups"
  | "infrastructure"
  | "api_keys"
  | "users"
  | "security_2fa"
  | "sessions"
  | "settings"
  | "audit";

export function AdminDashboardClient({
  metrics,
  initialTenants,
  initialUsers,
  initialPlans,
  initialSubscriptions,
  initialInvoices,
  initialGlobalSettings,
  initialAuditLogs,
}: Props) {
  const router = useRouter();
  const { setMobileNav } = useDashboardMobileNav();
  const [tab, setTab] = useState<AdminTab>("overview");
  const [inspectedTenantId, setInspectedTenantId] = useState<string | null>(null);
  const [tenants, setTenants] = useState(initialTenants);
  const [users, setUsers] = useState(initialUsers);
  const [subscriptions, setSubscriptions] = useState(initialSubscriptions);
  const [invoices, setInvoices] = useState(initialInvoices);
  const [settings, setSettings] = useState(initialGlobalSettings);

  useEffect(() => {
    setMobileNav({
      activeId: tab,
      onSelect: (id) => {
        setTab(id as AdminTab);
        if (typeof window !== "undefined") {
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
      },
      groups: [
        {
          title: "01. Operación SaaS",
          items: [
            { id: "overview", label: "Resumen ejecutivo", icon: <BarChart3 className="h-4 w-4" /> },
            { id: "tenants", label: "Barberías (Vista 360°)", icon: <Building2 className="h-4 w-4" /> },
            { id: "billing", label: "Planes y Facturación", icon: <CreditCard className="h-4 w-4" /> },
            { id: "feature_flags", label: "Feature Flags", icon: <Sliders className="h-4 w-4" /> },
          ],
        },
        {
          title: "02. Crecimiento Comercial",
          items: [
            { id: "vouchers", label: "Vouchers y Tarjetas 2.0", icon: <Gift className="h-4 w-4" /> },
            { id: "affiliates", label: "Referidos y Afiliados", icon: <Handshake className="h-4 w-4" /> },
            { id: "reports", label: "Reportes CSV / PDF", icon: <FileSpreadsheet className="h-4 w-4" /> },
          ],
        },
        {
          title: "03. Atención y Soporte",
          items: [
            { id: "support", label: "Tickets y Chat", icon: <MessageSquare className="h-4 w-4" /> },
            { id: "kb", label: "Base de Conocimientos", icon: <BookOpen className="h-4 w-4" /> },
            { id: "templates", label: "Plantillas de Correo", icon: <Mail className="h-4 w-4" /> },
          ],
        },
        {
          title: "04. Seguridad y Control",
          items: [
            { id: "users", label: "Usuarios y Operadores", icon: <Users className="h-4 w-4" /> },
            { id: "security_2fa", label: "Seguridad 2FA y Clave", icon: <ShieldCheck className="h-4 w-4" /> },
            { id: "sessions", label: "Sesiones y Dispositivos", icon: <KeyRound className="h-4 w-4" /> },
            { id: "audit", label: "Auditoría", icon: <ShieldAlert className="h-4 w-4" /> },
          ],
        },
        {
          title: "05. Infraestructura",
          items: [
            { id: "observability", label: "Monitoreo y Churn", icon: <Activity className="h-4 w-4" /> },
            { id: "backups", label: "Backups y Versiones", icon: <Database className="h-4 w-4" /> },
            { id: "infrastructure", label: "Servicios y Anuncios", icon: <Server className="h-4 w-4" /> },
          ],
        },
        {
          title: "06. Configuración",
          items: [
            { id: "api_keys", label: "API Keys", icon: <KeyRound className="h-4 w-4" /> },
            { id: "settings", label: "Configuración Global", icon: <Globe className="h-4 w-4" /> },
          ],
        },
      ],
    });
    return () => setMobileNav(null);
  }, [tab, setMobileNav]);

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

  async function handleImpersonate(tenantId: string) {
    setFeedback(null);
    const res = await fetch("/api/admin/impersonate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFeedback(data.error ?? "No fue posible iniciar acceso asistido");
      return;
    }
    router.push(data.redirectTo ?? "/dashboard/owner");
    router.refresh();
  }

  async function handleChangePlan(tenantId: string, planCode: string) {
    setFeedback(null);
    const res = await fetch("/api/admin/billing", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId, planCode }),
    });
    if (res.ok) {
      const billingRes = await fetch("/api/admin/billing");
      if (billingRes.ok) {
        const b = await billingRes.json();
        setSubscriptions(b.subscriptions ?? []);
        setInvoices(b.invoices ?? []);
      }
      setFeedback(`Plan actualizado a ${planCode.toUpperCase()}.`);
    }
  }

  async function handleIssueInvoice(tenantId: string) {
    const now = new Date();
    const periodLabel = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const res = await fetch("/api/admin/billing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId, periodLabel, markPaid: true }),
    });
    if (res.ok) {
      const billingRes = await fetch("/api/admin/billing");
      if (billingRes.ok) {
        const b = await billingRes.json();
        setInvoices(b.invoices ?? []);
      }
      setFeedback("Factura SaaS emitida y marcada como pagada.");
    }
  }

  async function handleToggleUser(userId: string, isActive: boolean) {
    const res = await fetch("/api/admin/users", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId, isActive }),
    });
    if (res.ok) {
      setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, isActive } : u)));
      setFeedback(`Usuario ${isActive ? "activado" : "desactivado"}.`);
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
    <div className="space-y-6">
      {/* Global SaaS Metrics Strip — clean hairline bar (no cards) */}
      <div className="grid grid-cols-2 lg:grid-cols-5 border-y border-white/[0.09] divide-y lg:divide-y-0 lg:divide-x divide-white/[0.09]">
        <div className="py-4 lg:px-4 first:lg:pl-0">
          <p className="text-xs font-medium text-[#86868b]">MRR SaaS</p>
          <p className="text-xl sm:text-2xl font-semibold tracking-[-0.03em] text-[#d4b06a] tabular-nums mt-1">
            {formatCurrency(metrics.mrrCents, settings.defaultCurrency, settings.defaultLocale)}
          </p>
        </div>
        <div className="py-4 lg:px-4">
          <p className="text-xs font-medium text-[#86868b]">Barberías Activas</p>
          <p className="text-xl sm:text-2xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums mt-1">
            {metrics.activeTenantsCount}{" "}
            <span className="text-xs text-[#86868b] font-normal">
              ({metrics.suspendedTenantsCount} susp.)
            </span>
          </p>
        </div>
        <div className="py-4 lg:px-4">
          <p className="text-xs font-medium text-[#86868b]">Usuarios Globales</p>
          <p className="text-xl sm:text-2xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums mt-1">
            {metrics.totalUsersCount}
          </p>
        </div>
        <div className="py-4 lg:px-4">
          <p className="text-xs font-medium text-[#86868b]">Citas Procesadas</p>
          <p className="text-xl sm:text-2xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums mt-1">
            {metrics.totalAppointmentsCount}
          </p>
        </div>
        <div className="py-4 lg:px-4 last:lg:pr-0">
          <p className="text-xs font-medium text-[#86868b]">GMV POS Global</p>
          <p className="text-xl sm:text-2xl font-semibold tracking-[-0.03em] text-[#e6c88a] tabular-nums mt-1">
            {formatCurrency(
              metrics.globalPosVolumeCents,
              settings.defaultCurrency,
              settings.defaultLocale,
            )}
          </p>
        </div>
      </div>

      {feedback && (
        <div className="border-y border-[#d4b06a]/30 bg-[#d4b06a]/[0.07] px-4 py-3 text-xs text-[#e6c88a]">
          {feedback}
        </div>
      )}

      {/* TAB: EXECUTIVE OVERVIEW */}
      {tab === "overview" && (
        <section className="space-y-6">
          <div className="pb-4 border-b border-white/[0.1] flex items-center justify-between">
            <div>
              <h2 className="text-xl font-semibold tracking-[-0.025em] flex items-center gap-2">
                <Activity className="h-5 w-5 text-[#d4b06a]" />
                Centro de Operaciones SaaS
              </h2>
              <p className="text-xs text-[#86868b] mt-1">
                ARR proyectado, salud de suscripciones e ingresos por plan en tiempo real.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setTab("vouchers")}
              className="btn-apple-white px-4 py-2 rounded-full text-xs"
            >
              Crear tarjeta / credenciales
            </button>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 border-y border-white/[0.1] divide-y lg:divide-y-0 lg:divide-x divide-white/[0.1] text-xs">
            <div className="py-4 lg:px-4 first:lg:pl-0">
              <p className="text-[#86868b]">ARR Proyectado (MRR × 12)</p>
              <p className="text-2xl font-semibold text-[#d4b06a] tabular-nums mt-1">
                {formatCurrency(metrics.mrrCents * 12, settings.defaultCurrency, settings.defaultLocale)}
              </p>
            </div>
            <div className="py-4 lg:px-4">
              <p className="text-[#86868b]">Pruebas activas (TRIALING)</p>
              <p className="text-2xl font-semibold text-[#f5f5f7] tabular-nums mt-1">
                {subscriptions.filter((s) => s.status === "TRIALING").length}
              </p>
            </div>
            <div className="py-4 lg:px-4">
              <p className="text-[#86868b]">Tasa de suspensión</p>
              <p className="text-2xl font-semibold text-[#f5f5f7] tabular-nums mt-1">
                {tenants.length > 0
                  ? `${((metrics.suspendedTenantsCount / tenants.length) * 100).toFixed(1)}%`
                  : "0%"}
              </p>
            </div>
            <div className="py-4 lg:px-4 last:lg:pr-0">
              <p className="text-[#86868b]">Facturas emitidas</p>
              <p className="text-2xl font-semibold text-[#f5f5f7] tabular-nums mt-1">
                {invoices.length}
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-[#86868b]">Distribución de barberías por plan</p>
            <div className="border-y border-white/[0.1] divide-y divide-white/[0.08] text-xs">
              {initialPlans.map((p) => {
                const count = subscriptions.filter((s) => s.planCode === p.code).length;
                return (
                  <div key={p.id} className="py-3.5 flex items-center justify-between">
                    <span className="font-medium text-[#f5f5f7]">
                      {p.name}{" "}
                      <span className="text-[#86868b] font-normal">
                        ({formatCurrency(p.priceCents, p.currency, settings.defaultLocale)}/mes)
                      </span>
                    </span>
                    <span className="tabular-nums text-[#d4b06a] font-semibold">
                      {count} {count === 1 ? "barbería" : "barberías"}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {tab === "vouchers" && <StaffVouchersPanel />}
      {tab === "affiliates" && (
        <StaffAffiliatesPanel
          currency={settings.defaultCurrency}
          locale={settings.defaultLocale}
        />
      )}
      {tab === "reports" && <StaffReportsPanel />}
      {tab === "support" && (
        <StaffSupportPanel
          tenants={tenants.map((t) => ({ id: t.id, name: t.name }))}
          initialSubTab="tickets"
        />
      )}
      {tab === "kb" && (
        <StaffSupportPanel
          tenants={tenants.map((t) => ({ id: t.id, name: t.name }))}
          initialSubTab="kb"
        />
      )}
      {tab === "templates" && <StaffTemplatesPanel />}
      {tab === "observability" && <StaffObservabilityPanel />}
      {tab === "backups" && <StaffBackupsReleasesPanel />}
      {tab === "api_keys" && (
        <StaffApiKeysPanel tenants={tenants.map((t) => ({ id: t.id, name: t.name }))} />
      )}
      {tab === "feature_flags" && <StaffFeatureFlagsPanel />}
      {tab === "infrastructure" && <StaffInfrastructurePanel />}
      {tab === "sessions" && <AdminTwoFactorPanel initialView="sessions" />}

      {/* TAB: TENANTS & ASSISTED SUPPORT */}
      {tab === "tenants" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-7 surface-card rounded-xl p-6 space-y-3">
            <h2 className="font-serif text-2xl font-semibold mb-2">Barberías / Tenants</h2>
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

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setInspectedTenantId(t.id)}
                    className="btn-ghost px-2.5 py-1 rounded-full text-xs flex items-center gap-1"
                  >
                    <Eye className="h-3.5 w-3.5 text-[#d4b06a]" />
                    Vista 360°
                  </button>
                  <Link href={`/b/${t.slug}`} className="btn-ghost px-2.5 py-1 rounded-full text-xs">
                    Portal
                  </Link>
                  {t.status === "ACTIVE" && (
                    <button
                      type="button"
                      onClick={() => handleImpersonate(t.id)}
                      className="btn-ghost px-2.5 py-1 rounded-full text-xs text-[#dfbe7a] flex items-center gap-1"
                    >
                      <Headphones className="h-3.5 w-3.5" />
                      Soporte
                    </button>
                  )}
                  {t.status === "ACTIVE" ? (
                    <button
                      type="button"
                      onClick={() => handleStatus(t.id, "SUSPENDED")}
                      className="px-2.5 py-1 rounded-full text-xs border border-amber-500/30 text-amber-300 hover:bg-amber-500/10"
                    >
                      Suspender
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleStatus(t.id, "ACTIVE")}
                      className="px-2.5 py-1 rounded-full text-xs border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/10"
                    >
                      Reactivar
                    </button>
                  )}
                </div>
              </div>
            ))}
          </section>

          {inspectedTenantId && (
            <StaffTenant360Modal
              tenantId={inspectedTenantId}
              onClose={() => setInspectedTenantId(null)}
            />
          )}

          <form onSubmit={handleCreateTenant} className="lg:col-span-5 surface-card rounded-xl p-6 space-y-3.5 h-fit">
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
        </div>
      )}

      {/* TAB: PLANS, SUBSCRIPTIONS & INVOICES */}
      {tab === "billing" && (
        <div className="space-y-6">
          <section className="surface-card rounded-xl p-6">
            <h2 className="font-serif text-2xl font-semibold mb-4">Suscripciones por Barbería</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-[#a19d94] border-b border-white/[0.08]">
                  <tr>
                    <th className="py-2.5 px-3">Barbería</th>
                    <th className="py-2.5 px-3">Plan Actual</th>
                    <th className="py-2.5 px-3">Máx. Sucursales</th>
                    <th className="py-2.5 px-3">Tarifa</th>
                    <th className="py-2.5 px-3">Cambiar Plan</th>
                    <th className="py-2.5 px-3">Facturar</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {subscriptions.map((sub) => (
                    <tr key={sub.id}>
                      <td className="py-3 px-3 font-medium text-[#f4f1ea]">{sub.tenantName}</td>
                      <td className="py-3 px-3 text-[#c9a45c] font-semibold">{sub.planName}</td>
                      <td className="py-3 px-3">{sub.maxBranches}</td>
                      <td className="py-3 px-3">
                        {formatCurrency(sub.priceCents, settings.defaultCurrency, settings.defaultLocale)}
                      </td>
                      <td className="py-3 px-3">
                        <select
                          value={sub.planCode}
                          onChange={(e) => handleChangePlan(sub.tenantId, e.target.value)}
                          className="input-dark rounded px-2 py-1 text-xs"
                        >
                          {initialPlans.map((p) => (
                            <option key={p.id} value={p.code}>
                              {p.name} ({p.maxBranches} suc.)
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => handleIssueInvoice(sub.tenantId)}
                          className="btn-ghost px-2.5 py-1 rounded text-xs"
                        >
                          Emitir factura
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="surface-card rounded-xl p-6">
            <h3 className="font-serif text-xl font-semibold mb-4">Facturación SaaS Reciente</h3>
            <div className="divide-y divide-white/[0.06] text-xs">
              {invoices.map((inv) => (
                <div key={inv.id} className="py-3 flex items-center justify-between gap-4">
                  <div>
                    <span className="font-mono text-[#c9a45c]">{inv.invoiceNumber}</span>
                    <span className="text-[#f4f1ea] font-medium ml-2">{inv.tenantName}</span>
                    <span className="text-[#a19d94] ml-2">Periodo {inv.periodLabel}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-semibold">
                      {formatCurrency(inv.amountCents, inv.currency, settings.defaultLocale)}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">
                      {inv.status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB: USERS & ROLES */}
      {tab === "users" && (
        <section className="surface-card rounded-xl p-6">
          <h2 className="font-serif text-2xl font-semibold mb-4">Usuarios y Roles del Sistema</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-[#a19d94] border-b border-white/[0.08]">
                <tr>
                  <th className="py-2.5 px-3">Usuario</th>
                  <th className="py-2.5 px-3">Rol</th>
                  <th className="py-2.5 px-3">Barbería</th>
                  <th className="py-2.5 px-3">Estado</th>
                  <th className="py-2.5 px-3">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="py-3 px-3">
                      <div className="font-medium text-[#f4f1ea]">{u.fullName}</div>
                      <div className="text-[#a19d94]">{u.email}</div>
                    </td>
                    <td className="py-3 px-3 font-semibold text-[#c9a45c]">{u.role}</td>
                    <td className="py-3 px-3 text-[#a19d94]">{u.tenantName ?? "Plataforma"}</td>
                    <td className="py-3 px-3">{u.isActive ? "Activo" : "Inactivo"}</td>
                    <td className="py-3 px-3">
                      {u.role !== "SUPER_ADMIN" && (
                        <button
                          type="button"
                          onClick={() => handleToggleUser(u.id, !u.isActive)}
                          className="btn-ghost px-2.5 py-1 rounded text-xs"
                        >
                          {u.isActive ? "Desactivar" : "Activar"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB: GLOBAL SETTINGS */}
      {tab === "settings" && (
        <form onSubmit={handleSaveGlobal} className="surface-card rounded-xl p-6 max-w-lg space-y-4">
          <h2 className="font-serif text-2xl font-semibold">Configuración Global SaaS</h2>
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
          <button type="submit" className="btn-gold px-5 py-2.5 rounded-md text-sm">
            Guardar defaults globales
          </button>
        </form>
      )}

      {/* TAB: SECURITY 2FA QR */}
      {tab === "security_2fa" && <AdminTwoFactorPanel />}

      {/* TAB: AUDIT LOGS */}
      {tab === "audit" && (
        <section className="surface-card rounded-xl p-6">
          <h2 className="font-serif text-2xl font-semibold mb-4">Bitácora de Auditoría Global</h2>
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
      )}
    </div>
  );
}
