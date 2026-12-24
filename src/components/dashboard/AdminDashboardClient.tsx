"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { permittedNavigation } from "@/lib/dashboard-navigation";
import {
  Activity,
  BarChart3,
  BookOpen,
  Building2,
  Copy,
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
  Sparkles,
  Users,
} from "lucide-react";
import { formatCurrency } from "@/lib/format";
import type { StaffPermission } from "@/lib/security/staff-permissions";
import type { GlobalSaasMetrics } from "@/modules/admin/service";
import { AdminTwoFactorPanel } from "./AdminTwoFactorPanel";
import { StaffVouchersPanel } from "./StaffVouchersPanel";
import { LoyaltyAnalyticsPanel } from "./LoyaltyAnalyticsPanel";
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
import { SupportActivityBell } from "./SupportActivityBell";
const StaffFinancialAlertsPanel = dynamic(() => import("./StaffFinancialAlertsPanel").then(m => m.StaffFinancialAlertsPanel), { loading: () => <p role="status">Cargando alertas financieras…</p> });
const FinancialReconciliationReport = dynamic(() => import("./FinancialReconciliationReport").then(m => m.FinancialReconciliationReport), { loading: () => <p role="status">Cargando conciliación…</p> });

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
  signupAvailable: boolean;
}

interface SubscriptionRow {
  id: string;
  tenantId: string;
  tenantName: string;
  planCode: string;
  planName: string;
  priceCents: number;
  maxBranches: number;
  billingCycle?: string;
  effectivePriceCents?: number;
  currency?: string;
  managed?: boolean | null;
  stripeManaged?: boolean | null;
  currentPeriodEnd?: string;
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
  managed?: boolean | null;
  stripeManaged?: boolean | null;
  refundedCents?: number | null;
}

interface AuditRow {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  createdAt: string;
}

interface Props {
  staffPermissions: StaffPermission[];
  paymentAlerts: { tenantId: string; name: string; open: number }[];
  billingSchemaReady: boolean;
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
  | "financial"
  | "loyalty"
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

const TAB_PERMISSION: Record<AdminTab, StaffPermission> = {
  overview: "overview:read",
  tenants: "tenants:read",
  billing: "billing:read",
  financial: "billing:read",
  feature_flags: "billing:read",
  loyalty:"loyalty:read",
  vouchers: "vouchers:read",
  affiliates: "vouchers:read",
  reports: "overview:read",
  support: "support:read",
  kb: "overview:read",
  templates: "overview:read",
  observability: "infrastructure:read",
  backups: "infrastructure:read",
  infrastructure: "overview:read",
  api_keys: "settings:write",
  users: "users:read",
  security_2fa: "security:own",
  sessions: "security:sessions",
  settings: "settings:write",
  audit: "audit:read",
};

export function AdminDashboardClient({
  staffPermissions,
  paymentAlerts,
  billingSchemaReady,
  metrics,
  initialTenants,
  initialUsers,
  initialPlans,
  initialSubscriptions,
  initialInvoices,
  initialGlobalSettings,
  initialAuditLogs,
}: Props) {
  const { setMobileNav } = useDashboardMobileNav();
  const [selectedTab, setTab] = useState<AdminTab>("overview");
  const tab = staffPermissions.includes(TAB_PERMISSION[selectedTab]) ? selectedTab : "overview";
  const canReadBilling = staffPermissions.includes("billing:read");
  const canWriteBilling = billingSchemaReady && staffPermissions.includes("billing:write");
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
        const target = id as AdminTab;
        if (!staffPermissions.includes(TAB_PERMISSION[target])) return;
        setTab(target);
        if (typeof window !== "undefined") {
          window.scrollTo({ top: 0, behavior: "instant" });
        }
      },
      groups: permittedNavigation([
        {
          title: "Operación SaaS",
          items: [
            { id: "overview", label: "Resumen ejecutivo", icon: <BarChart3 className="h-4 w-4" /> },
            { id: "tenants", label: "Barberías (Vista 360°)", icon: <Building2 className="h-4 w-4" /> },
          ],
        },
        {
          title: "Finanzas y control",
          items: [
            { id: "billing", label: "Planes y Facturación", icon: <CreditCard className="h-4 w-4" /> },
            { id: "financial", label: "Pagos y conciliación", icon: <Activity className="h-4 w-4" /> },
            { id: "feature_flags", label: "Feature Flags", icon: <Sliders className="h-4 w-4" /> },
          ],
        },
        {
          title: "Comercial y fidelización",
          items: [
            { id: "vouchers", label: "Vouchers y Tarjetas 2.0", icon: <Gift className="h-4 w-4" /> },
            { id: "affiliates", label: "Referidos y Afiliados", icon: <Handshake className="h-4 w-4" /> },
            { id:"loyalty",label:"Fidelización global",icon:<BarChart3 className="h-4 w-4"/> },
            { id: "reports", label: "Reportes CSV / PDF", icon: <FileSpreadsheet className="h-4 w-4" /> },
          ],
        },
        {
          title: "Soporte y comunicación",
          items: [
            { id: "support", label: "Tickets y Chat", icon: <MessageSquare className="h-4 w-4" /> },
            { id: "kb", label: "Base de Conocimientos", icon: <BookOpen className="h-4 w-4" /> },
            { id: "templates", label: "Plantillas de Correo", icon: <Mail className="h-4 w-4" /> },
          ],
        },
        {
          title: "Seguridad y acceso",
          items: [
            { id: "users", label: "Usuarios y Operadores", icon: <Users className="h-4 w-4" /> },
            { id: "security_2fa", label: "Seguridad 2FA y Clave", icon: <ShieldCheck className="h-4 w-4" /> },
            { id: "sessions", label: "Sesiones y Dispositivos", icon: <KeyRound className="h-4 w-4" /> },
            { id: "audit", label: "Auditoría", icon: <ShieldAlert className="h-4 w-4" /> },
          ],
        },
        {
          title: "Infraestructura",
          items: [
            { id: "observability", label: "Monitoreo y Churn", icon: <Activity className="h-4 w-4" /> },
            { id: "backups", label: "Backups y Versiones", icon: <Database className="h-4 w-4" /> },
            { id: "infrastructure", label: "Servicios y Anuncios", icon: <Server className="h-4 w-4" /> },
          ],
        },
        {
          title: "Configuración",
          items: [
            { id: "api_keys", label: "API Keys", icon: <KeyRound className="h-4 w-4" /> },
            { id: "settings", label: "Configuración Global", icon: <Globe className="h-4 w-4" /> },
          ],
        },
      ], id => staffPermissions.includes(TAB_PERMISSION[id as AdminTab])),
    });
    return () => setMobileNav(null);
  }, [tab, setMobileNav, staffPermissions]);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerPassword, setOwnerPassword] = useState("");
  const [planCode, setPlanCode] = useState("pro");
  const [billingCycle, setBillingCycle] = useState<"MONTHLY" | "SEMIANNUAL" | "ANNUAL">("MONTHLY");
  const [freeDays, setFreeDays] = useState(7);
  const [onboardingPkg, setOnboardingPkg] = useState<{
    shopName: string;
    slug: string;
    ownerName: string;
    ownerEmail: string;
    ownerPassword: string;
    planName: string;
    billingCycle: string;
    freeDays: number;
    freeUntil: string;
    loginUrl: string;
    bookingUrl: string;
  } | null>(null);

  // Staff Operator creator state
  const [opName, setOpName] = useState("");
  const [opEmail, setOpEmail] = useState("");
  const [opRole, setOpRole] = useState<"ADMIN" | "SUPPORT" | "BILLING" | "SALES" | "AUDITOR">("SUPPORT");
  const [opPassword, setOpPassword] = useState("");
  const [operatorPkg, setOperatorPkg] = useState<{
    fullName: string;
    email: string;
    staffRole: string;
    password: string;
    totpSecret: string;
    staffLoginUrl: string;
  } | null>(null);

  const [supportBusy, setSupportBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  function generateStrongQuickPassword(prefix = "Vor"): string {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    const arr = new Uint8Array(10);
    if (typeof window !== "undefined" && window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < arr.length; i += 1) arr[i] = Math.floor(Math.random() * 256);
    }
    let body = "";
    for (let i = 0; i < arr.length; i += 1) {
      body += chars[arr[i] % chars.length];
    }
    return `${prefix}#${body}9!`;
  }

  function handleGenerateQuickEmail() {
    const base = (slug || name || "cliente")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 28) || "barberia";
    const suffix = Math.floor(100 + Math.random() * 900);
    setOwnerEmail(`${base}.${suffix}@vorantheus.com`);
  }

  function buildClientCopyText(pkg: NonNullable<typeof onboardingPkg>): string {
    return [
      `Hola ${pkg.ownerName}, ¡bienvenido a Vorantheus Barber!`,
      ``,
      `Tu barbería "${pkg.shopName}" ya está lista:`,
      `• Panel de administración: ${pkg.loginUrl}`,
      `• Tu enlace público de citas 24/7: ${pkg.bookingUrl}`,
      `• Correo de acceso: ${pkg.ownerEmail}`,
      `• Contraseña temporal: ${pkg.ownerPassword}`,
      `• Plan: ${pkg.planName} (${pkg.billingCycle}) — ${pkg.freeDays} días gratis hasta ${new Date(pkg.freeUntil).toLocaleDateString("es-MX")}`,
      ``,
      `Te recomendamos cambiar tu contraseña al iniciar sesión.`,
    ].join("\n");
  }

  async function handleCreateTenant(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setOnboardingPkg(null);
    const res = await fetch("/api/admin/tenants", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        slug,
        ownerName,
        ownerEmail,
        ownerPassword: ownerPassword.trim() || undefined,
        planCode,
        billingCycle,
        freeDays,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFeedback(data.error ?? "No se pudo crear la barbería");
      return;
    }
    setTenants((prev) => [{ ...data.tenant, createdAt: new Date().toISOString() }, ...prev]);
    if (data.onboardingPackage) {
      setOnboardingPkg(data.onboardingPackage);
    }
    setName("");
    setSlug("");
    setOwnerName("");
    setOwnerEmail("");
    setOwnerPassword("");
    setFeedback(`Barbería "${data.tenant.name}" aprovisionada. Ya puedes copiar todo para enviarlo al cliente.`);
  }

  async function handleCreateStaffOperator(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setOperatorPkg(null);
    const res = await fetch("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: opName,
        email: opEmail,
        staffRole: opRole,
        password: opPassword.trim() || undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFeedback(data.error ?? "No se pudo crear el operador Staff");
      return;
    }
    if (data.user) {
      setUsers((prev) => [data.user, ...prev]);
    }
    if (data.operatorPackage) {
      setOperatorPkg(data.operatorPackage);
    }
    setOpName("");
    setOpEmail("");
    setOpPassword("");
    setFeedback(`Operador Staff "${data.user?.fullName}" creado con 2FA obligatorio.`);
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
    if (supportBusy) return;
    setSupportBusy(true);
    setFeedback(null);
    try {
      const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
      const start = await fetch("/api/admin/impersonate", {
        method: "POST", headers: { "Content-Type": "application/json" }, referrerPolicy: "strict-origin-when-cross-origin", cache: "no-store",
        body: JSON.stringify({ tenantId, codeChallenge: challenge }),
      });
      const data = await start.json();
      if (!start.ok) throw new Error(data.error ?? "No fue posible iniciar acceso asistido");
      const exchange = new URL(data.exchangeUrl);
      if (exchange.protocol !== "https:" || exchange.pathname !== "/api/auth/support/handoff" || exchange.username || exchange.password || exchange.search || exchange.hash) {
        throw new Error("Destino de soporte inválido");
      }
      const result = await fetch(exchange.href, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        redirect: "error", cache: "no-store", body: JSON.stringify({ grant: data.grant, verifier }),
      });
      const response = await result.json();
      if (!result.ok) throw new Error(response.error ?? "No se pudo abrir el acceso asistido");
      window.location.assign(new URL("/dashboard/owner", exchange.origin).href);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "No se pudo iniciar acceso asistido");
    } finally {
      setSupportBusy(false);
    }
  }

  async function handleChangePlan(tenantId: string, planCode: string) {
    if (!window.confirm("¿Cambiar el plan de esta barbería? Se actualizarán permisos y límites; no se eliminarán datos ni se prorrateará el ciclo vigente.")) return;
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
    } else setFeedback((await res.json()).error ?? "No se pudo cambiar el plan.");
  }

  async function handleIssueInvoice(tenantId: string) {
    const now = new Date();
    const periodLabel = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const res = await fetch("/api/admin/billing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId, periodLabel, markPaid: false }),
    });
    if (res.ok) {
      const billingRes = await fetch("/api/admin/billing");
      if (billingRes.ok) {
        const b = await billingRes.json();
        setInvoices(b.invoices ?? []);
      }
      setFeedback("Factura SaaS emitida, pendiente de conciliación.");
    } else setFeedback((await res.json()).error ?? "No se pudo emitir la factura.");
  }

  async function billingAction(body: Record<string, unknown>) {
    const res = await fetch("/api/admin/billing/lifecycle", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const result=await res.json();
    if(!res.ok){setFeedback(result.error ?? "No se pudo completar la acción.");return;}
    if(typeof result.url==="string") window.prompt("Enlace Stripe TEST (no es un cobro real)",result.url);
    const refreshed=await fetch("/api/admin/billing");
    if(refreshed.ok){const data=await refreshed.json();setSubscriptions(data.subscriptions);setInvoices(data.invoices);}
    setFeedback("Acción de facturación registrada.");
  }

  async function handleEnroll(tenantId:string) {
    if(window.confirm("¿Activar el ciclo automático de esta barbería? Al vencer se emitirá una factura y, si continúa impaga, se suspenderá tras 3 días. Confirma que el contrato y sus períodos anteriores están conciliados.")) {
      await billingAction({action:"enroll",tenantId,confirm:true});
    }
  }

  async function stripeStaffAction(body:Record<string,unknown>) {
    const res=await fetch("/api/admin/billing/stripe",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const data=await res.json();setFeedback(res.ok?"Operación Stripe TEST registrada.":data.error??"Revisión requerida.");
    const refreshed=await fetch("/api/admin/billing");if(refreshed.ok){const b=await refreshed.json();setInvoices(b.invoices??[]);}
  }
  async function handleReconcile(inv:InvoiceRow) {
    const reference=window.prompt("Referencia bancaria o comprobante único verificado.");
    if(!reference)return;
    const amount=window.prompt("Importe recibido en "+inv.currency+" (sin separador de miles, hasta 2 decimales).");
    if(!amount || !/^\d+(\.\d{1,2})?$/.test(amount))return;
    const cents=Math.round(Number(amount)*100);
    if(cents!==inv.amountCents){setFeedback("El importe no coincide con la factura.");return;}
    if(!window.confirm("Confirmar pago externo verificado de "+inv.invoiceNumber+"; no se efectuará un cargo."))return;
    await billingAction({action:"reconcile",invoiceId:inv.id,reference,amountCents:cents,currency:inv.currency,confirm:true});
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
      {staffPermissions.includes("support:read") && <SupportActivityBell staff onOpen={() => setTab("support")} />}
      {/* Global SaaS metrics are visible on the overview only. */}
      {tab === "overview" && <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        <div className="dashboard-kpi">
          <p className="text-xs font-medium text-[#86868b]">MRR SaaS</p>
          <p className="text-xl sm:text-2xl font-semibold tracking-[-0.03em] text-[#d4b06a] tabular-nums mt-1">
            {canReadBilling ? formatCurrency(metrics.mrrCents, settings.defaultCurrency, settings.defaultLocale) : "—"}
          </p>
        </div>
        <div className="dashboard-kpi">
          <p className="text-xs font-medium text-[#86868b]">Barberías Activas</p>
          <p className="text-xl sm:text-2xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums mt-1">
            {metrics.activeTenantsCount}{" "}
            <span className="text-xs text-[#86868b] font-normal">
              ({metrics.suspendedTenantsCount} susp.)
            </span>
          </p>
        </div>
        <div className="dashboard-kpi">
          <p className="text-xs font-medium text-[#86868b]">Usuarios Globales</p>
          <p className="text-xl sm:text-2xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums mt-1">
            {metrics.totalUsersCount}
          </p>
        </div>
        <div className="dashboard-kpi">
          <p className="text-xs font-medium text-[#86868b]">Citas Procesadas</p>
          <p className="text-xl sm:text-2xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums mt-1">
            {metrics.totalAppointmentsCount}
          </p>
        </div>
        <div className="dashboard-kpi col-span-2 xl:col-span-1">
          <p className="text-xs font-medium text-[#86868b]">GMV POS Global</p>
          <p className="text-xl sm:text-2xl font-semibold tracking-[-0.03em] text-[#e6c88a] tabular-nums mt-1">
            {canReadBilling ? formatCurrency(metrics.globalPosVolumeCents, settings.defaultCurrency, settings.defaultLocale) : "—"}
          </p>
        </div>
      </div>}

      {tab === "overview" && canReadBilling && paymentAlerts.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/30 bg-amber-400/10 p-4">
          <p className="text-sm text-amber-200">Hay expedientes financieros abiertos que requieren revisión.</p>
          <button type="button" className="btn-ghost min-h-10 rounded-lg px-3 text-sm" onClick={() => setTab("financial")}>Revisar alertas financieras</button>
        </div>
      )}
      {canReadBilling && !billingSchemaReady && (
        <p role="alert" className="border border-amber-500/40 rounded-lg p-3 text-amber-300 text-sm">
          Facturación SaaS en mantenimiento. Se muestran datos históricos; la gestión de ciclos, cambios de plan y facturas está bloqueada hasta verificar las migraciones.
        </p>
      )}

      {feedback && (
        <div className="border-y border-[#d4b06a]/30 bg-[#d4b06a]/[0.07] px-4 py-3 text-xs text-[#e6c88a]">
          {feedback}
        </div>
      )}

      {/* TAB: EXECUTIVE OVERVIEW */}
      {tab === "overview" && (
        <section className="space-y-6">
          <div className="pb-4 border-b border-white/[0.1] flex flex-wrap items-center justify-between gap-3">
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
              disabled={!staffPermissions.includes("vouchers:write")}
              className="btn-apple-white px-4 py-2 rounded-full text-xs"
            >
              Crear tarjeta / credenciales
            </button>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 border-y border-white/[0.1] divide-y lg:divide-y-0 lg:divide-x divide-white/[0.1] text-xs">
            <div className="py-4 lg:px-4 first:lg:pl-0">
              <p className="text-[#86868b]">ARR Proyectado (MRR × 12)</p>
              <p className="text-2xl font-semibold text-[#d4b06a] tabular-nums mt-1">
                {canReadBilling ? formatCurrency(metrics.mrrCents * 12, settings.defaultCurrency, settings.defaultLocale) : "—"}
              </p>
            </div>
            <div className="py-4 lg:px-4">
              <p className="text-[#86868b]">Pruebas activas (TRIALING)</p>
              <p className="text-2xl font-semibold text-[#f5f5f7] tabular-nums mt-1">
                {canReadBilling ? subscriptions.filter((s) => s.status === "TRIALING").length : "—"}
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
                {canReadBilling ? invoices.length : "—"}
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

      {tab === "financial" && canReadBilling && <div className="space-y-5">
        <section className="surface-card rounded-xl p-4" aria-label="Alertas financieras">
          <h2 className="font-semibold">Alertas de pagos y conciliación</h2>
          {paymentAlerts.length ? <ul className="divide-y divide-white/10">{paymentAlerts.map(alert => <li key={alert.tenantId} className="flex flex-wrap justify-between gap-2 py-2 text-sm"><span>{alert.name}</span><span className="text-amber-300">{alert.open} expedientes abiertos</span></li>)}</ul> : <p className="mt-2 text-sm text-[#a19d94]">Sin expedientes abiertos.</p>}
        </section>
        <StaffFinancialAlertsPanel canResolve={staffPermissions.includes("billing:write")} />
        <FinancialReconciliationReport staff />
      </div>}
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
      {tab === "templates" && <><StaffTemplatesPanel /><Link href="/dashboard/admin/legal" className="inline-block mt-5 underline">Administrar documentos legales</Link></>}
      {tab === "observability" && <StaffObservabilityPanel />}
      {tab === "backups" && <StaffBackupsReleasesPanel />}
      {tab === "api_keys" && (
        <StaffApiKeysPanel tenants={tenants.map((t) => ({ id: t.id, name: t.name }))} />
      )}
      {tab === "feature_flags" && <StaffFeatureFlagsPanel />}
      {tab === "loyalty" && <LoyaltyAnalyticsPanel staff/>}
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
                      disabled={supportBusy}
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
              <Plus className="h-4 w-4 text-[#d4b06a]" />
              Crear nueva barbería
            </h3>
            <input
              required
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setSlug(
                  e.target.value
                    .toLowerCase()
                    .normalize("NFD")
                    .replace(/[\u0300-\u036f]/g, "")
                    .replace(/[^a-z0-9]+/g, "-")
                    .replace(/^-+|-+$/g, "")
                    .slice(0, 48),
                );
              }}
              placeholder="Nombre de la barbería"
              className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
            <input
              required
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
              placeholder="slug-url (ej. regia-barber)"
              className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm font-mono"
            />
            <input
              required
              value={ownerName}
              onChange={(e) => setOwnerName(e.target.value)}
              placeholder="Nombre del dueño"
              className="input-dark w-full rounded-xl px-3.5 py-2.5 text-sm"
            />

            {/* Owner Email + Quick Generator */}
            <div className="flex gap-2">
              <input
                required
                type="email"
                value={ownerEmail}
                onChange={(e) => setOwnerEmail(e.target.value)}
                placeholder="correo-dueno@ejemplo.com"
                className="input-dark flex-1 rounded-xl px-3.5 py-2.5 text-sm"
              />
              <button
                type="button"
                onClick={handleGenerateQuickEmail}
                className="btn-ghost px-3 py-2 rounded-xl text-xs whitespace-nowrap flex items-center gap-1"
                title="Generar correo rápido"
              >
                <Sparkles className="h-3.5 w-3.5 text-[#d4b06a]" />
                Correo
              </button>
            </div>

            {/* Owner Password + Quick Generator */}
            <div className="flex gap-2">
              <input
                value={ownerPassword}
                onChange={(e) => setOwnerPassword(e.target.value)}
                placeholder="Contraseña (o genera una rápida)"
                className="input-dark flex-1 rounded-xl px-3.5 py-2.5 text-sm font-mono"
              />
              <button
                type="button"
                onClick={() => setOwnerPassword(generateStrongQuickPassword("Vor"))}
                className="btn-ghost px-3 py-2 rounded-xl text-xs whitespace-nowrap flex items-center gap-1"
                title="Generar contraseña segura"
              >
                <KeyRound className="h-3.5 w-3.5 text-[#d4b06a]" />
                Clave
              </button>
            </div>

            {/* Plan, Cycle & Free Days */}
            <div className="grid grid-cols-3 gap-2">
              <select
                value={planCode}
                onChange={(e) => setPlanCode(e.target.value)}
                className="input-dark rounded-xl px-2.5 py-2 text-xs"
              >
                {initialPlans.filter(p => p.signupAvailable).map((p) => (
                  <option key={p.id} value={p.code}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select
                value={billingCycle}
                onChange={(e) =>
                  setBillingCycle(e.target.value as "MONTHLY" | "SEMIANNUAL" | "ANNUAL")
                }
                className="input-dark rounded-xl px-2.5 py-2 text-xs"
              >
                <option value="MONTHLY">Mensual</option>
                <option value="SEMIANNUAL">6 Meses</option>
                <option value="ANNUAL">Anual</option>
              </select>
              <input
                type="number"
                min={0}
                max={365}
                value={freeDays}
                onChange={(e) => setFreeDays(Number(e.target.value))}
                title="Días gratis / cortesía"
                placeholder="Días gratis"
                className="input-dark rounded-xl px-2.5 py-2 text-xs"
              />
            </div>

            <button type="submit" className="btn-gold w-full py-2.5 rounded-full text-sm">
              Aprovisionar barbería
            </button>

            {onboardingPkg && (
              <div className="pt-4 border-t border-white/[0.1] space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-emerald-300">
                    ¡Listo! Copia y envía al cliente:
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(buildClientCopyText(onboardingPkg));
                      setFeedback("Paquete completo de bienvenida copiado al portapapeles.");
                    }}
                    className="btn-apple-white px-3 py-1 rounded-full text-[11px] flex items-center gap-1"
                  >
                    <Copy className="h-3 w-3" />
                    Copiar todo
                  </button>
                </div>
                <pre className="whitespace-pre-wrap font-mono text-[11px] text-[#f5f5f7] bg-black/70 border border-white/[0.1] rounded-xl p-3 select-all">
                  {buildClientCopyText(onboardingPkg)}
                </pre>
              </div>
            )}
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
                    <th className="py-2.5 px-3">Ciclo y facturación</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {subscriptions.map((sub) => (
                    <tr key={sub.id}>
                      <td className="py-3 px-3 font-medium text-[#f4f1ea]">{sub.tenantName}</td>
                      <td className="py-3 px-3 text-[#c9a45c] font-semibold">{sub.planName}</td>
                      <td className="py-3 px-3">{sub.maxBranches}</td>
                      <td className="py-3 px-3">
                        {formatCurrency(sub.effectivePriceCents ?? sub.priceCents, sub.currency ?? settings.defaultCurrency, settings.defaultLocale)}
                        <div className="text-[#86868b]">{sub.billingCycle} · {sub.status}</div>
                        {sub.currentPeriodEnd && <div>Vence {new Date(sub.currentPeriodEnd).toLocaleDateString("es-MX")}</div>}
                      </td>
                      <td className="py-3 px-3">
                        <select
                          value={sub.planCode}
                          disabled={!canWriteBilling || sub.stripeManaged === true || (sub.managed === true && sub.status==="PAST_DUE")}
                          onChange={(e) => handleChangePlan(sub.tenantId, e.target.value)}
                          className="input-dark rounded px-2 py-1 text-xs"
                        >
                          {initialPlans.filter(p => p.signupAvailable || p.code === sub.planCode).map((p) => (
                            <option key={p.id} value={p.code}>
                              {p.name} ({p.maxBranches} suc.)
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-3 px-3">
                        {!billingSchemaReady ? <span>Solo lectura</span> : sub.managed ? <span className="text-emerald-300">{sub.stripeManaged?"Stripe Billing TEST":"Ciclo administrado"}</span> : canWriteBilling && <div className="flex gap-2 flex-wrap">
                          <button type="button" onClick={() => handleIssueInvoice(sub.tenantId)} className="btn-ghost px-2.5 py-1 rounded text-xs">Emitir factura</button>
                          <button type="button" onClick={() => handleEnroll(sub.tenantId)} className="btn-ghost px-2.5 py-1 rounded text-xs">Activar ciclo</button>
                        </div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="surface-card rounded-xl p-6">
            <h3 className="font-serif text-xl font-semibold mb-4">Facturación SaaS Reciente</h3>
            {process.env.NODE_ENV==="development" && canWriteBilling && <button type="button" className="btn-ghost px-2 py-1 rounded text-xs" onClick={()=>{const eventId=window.prompt("ID de evento Stripe TEST (evt_...)");if(eventId)void stripeStaffAction({action:"replay",eventId,confirm:true});}}>Reconciliar evento Stripe TEST</button>}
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
                      {inv.status}{inv.stripeManaged?" · Stripe TEST":""}
                    </span>
                    {!!inv.refundedCents && <span>Reembolsado {formatCurrency(inv.refundedCents,inv.currency,settings.defaultLocale)}</span>}
                    {process.env.NODE_ENV==="development" && inv.stripeManaged && inv.status==="PAID" && !inv.refundedCents && canWriteBilling && <button type="button" className="btn-ghost px-2 py-1 rounded" onClick={()=>{if(window.confirm("¿Solicitar reembolso íntegro de prueba? No altera automáticamente el acceso."))void stripeStaffAction({action:"refund",invoiceId:inv.id,amountCents:inv.amountCents,confirm:true});}}>Reembolso TEST</button>}
                    {inv.status==="OPEN" && !inv.stripeManaged && canWriteBilling && <button type="button" className="btn-ghost px-2 py-1 rounded" onClick={()=>handleReconcile(inv)}>Conciliar pago</button>}
                    {process.env.NODE_ENV==="development" && inv.managed && inv.status==="OPEN" && canWriteBilling && <button type="button" className="btn-ghost px-2 py-1 rounded" onClick={()=>billingAction({action:"test_checkout",invoiceId:inv.id})}>Stripe TEST</button>}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB: USERS & ROLES */}
      {tab === "users" && (
        <div className="space-y-6">
          <form onSubmit={handleCreateStaffOperator} className="pb-6 border-b border-white/[0.1] space-y-3">
            <div>
              <h3 className="text-base font-semibold">Crear nuevo operador Staff Vorantheus</h3>
              <p className="text-xs text-[#86868b] mt-0.5">
                Asigna permisos granulares (Soporte, Facturación, Ventas, Auditoría o Admin) con 2FA obligatorio.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-2.5">
              <input
                required
                value={opName}
                onChange={(e) => setOpName(e.target.value)}
                placeholder="Nombre del operador"
                className="input-dark rounded-xl px-3 py-2 text-xs"
              />
              <input
                type="email"
                required
                value={opEmail}
                onChange={(e) => setOpEmail(e.target.value)}
                placeholder="operador@vorantheus.com"
                className="input-dark rounded-xl px-3 py-2 text-xs"
              />
              <select
                value={opRole}
                onChange={(e) =>
                  setOpRole(
                    e.target.value as "ADMIN" | "SUPPORT" | "BILLING" | "SALES" | "AUDITOR",
                  )
                }
                className="input-dark rounded-xl px-3 py-2 text-xs"
              >
                <option value="SUPPORT">SUPPORT (Soporte)</option>
                <option value="BILLING">BILLING (Facturación)</option>
                <option value="SALES">SALES (Ventas/Vouchers)</option>
                <option value="AUDITOR">AUDITOR (Solo lectura)</option>
                <option value="ADMIN">ADMIN (General)</option>
              </select>
              <div className="flex gap-1.5">
                <input
                  value={opPassword}
                  onChange={(e) => setOpPassword(e.target.value)}
                  placeholder="Contraseña"
                  className="input-dark flex-1 rounded-xl px-3 py-2 text-xs font-mono"
                />
                <button
                  type="button"
                  onClick={() => setOpPassword(generateStrongQuickPassword("Staff"))}
                  className="btn-ghost px-2.5 py-2 rounded-xl text-xs"
                  title="Generar clave"
                >
                  <KeyRound className="h-3.5 w-3.5 text-[#d4b06a]" />
                </button>
              </div>
              <button type="submit" className="btn-apple-white rounded-full text-xs py-2">
                Crear operador
              </button>
            </div>

            {operatorPkg && (
              <div className="border-y border-emerald-500/30 bg-emerald-500/[0.06] py-3 px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div className="font-mono text-[11px] space-y-0.5">
                  <p className="text-emerald-300 font-sans font-semibold">
                    Operador {operatorPkg.fullName} ({operatorPkg.staffRole}) listo:
                  </p>
                  <p>Correo: {operatorPkg.email} · Clave: {operatorPkg.password}</p>
                  <p>Secreto 2FA (Base32): {operatorPkg.totpSecret}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(
                      `Portal Staff: ${operatorPkg.staffLoginUrl}\nRol: ${operatorPkg.staffRole}\nCorreo: ${operatorPkg.email}\nContraseña: ${operatorPkg.password}\nClave 2FA (Google Authenticator): ${operatorPkg.totpSecret}`,
                    );
                    setFeedback("Credenciales del operador copiadas.");
                  }}
                  className="btn-ghost px-3 py-1.5 rounded-full text-[11px] flex items-center gap-1 shrink-0"
                >
                  <Copy className="h-3 w-3" />
                  Copiar credenciales
                </button>
              </div>
            )}
          </form>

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
        </div>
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
