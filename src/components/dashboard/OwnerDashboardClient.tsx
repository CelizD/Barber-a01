"use client";

import { OwnerSaasBillingPanel } from "./OwnerSaasBillingPanel";
import { CommercialUsagePanel } from "./CommercialUsagePanel";
import type { CommercialUsage } from "@/modules/billing/commercial-access";
import type { CommercialEntitlements } from "@/modules/billing/commercial-catalog";
import { TeamPermissionsPanel } from "./TeamPermissionsPanel";
import { defaultTenantPermissions, type TenantPermission } from "@/lib/security/tenant-permissions";
import { TenantAuditPanel } from "./TenantAuditPanel";

import { useEffect, useState } from "react";
import { useClientPage } from "./useClientPage";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  BarChart3,
  Database,
  BellRing,
  Building2,
  Calendar,
  Camera,
  Check,
  Clock,
  Crown,
  Eye,
  EyeOff,
  FileText,
  Flag,
  Gift,
  Megaphone,
  Package,
  QrCode,
  Receipt,
  Scissors,
  Settings,
  Headphones,
  Sparkles,
  Star,
  Users,
  Wallet,
} from "lucide-react";
import { formatCurrency } from "@/lib/format";
import { useDashboardMobileNav } from "./DashboardShell";
import { SupportActivityBell } from "./SupportActivityBell";
import type { BarberRankingRow, RankingPeriod, RankingSortBy } from "@/modules/reviews/service";
import type { DailyCashSummary } from "@/modules/pos/service";
import type { BarberPayrollRow } from "@/modules/payroll/service";
import type { ProductWithAlert } from "@/modules/inventory/service";
import type { ClientLoyaltyBalance, OffPeakPromoShape } from "@/modules/marketing/service";
import type { BusinessReport } from "@/modules/analytics/service";
import type { ClientMembershipItem, MembershipPlanItem } from "@/modules/memberships/service";
import type { WalkInEntryItem } from "@/modules/walkin/service";
import type { WaitlistRow } from "@/modules/waitlist/service";
import type {
  GiftCardItem,
  GiftCardRedemptionItem,
  PackagePlanItem,
} from "@/modules/giftcards/service";
import type { FiscalProfileView, ReceiptListItem } from "@/modules/receipts/service";
const PosPanel = dynamic(() => import("./PosPanel").then(m => m.PosPanel), { loading: () => <p role="status" className="text-sm text-[#b6b6bf]">Cargando módulo…</p> });
const PaymentOperationsPanel = dynamic(() => import("./PaymentOperationsPanel").then(m => m.PaymentOperationsPanel), { loading: () => <p role="status" className="text-sm text-[#b6b6bf]">Cargando módulo…</p> });
const PayrollPanel = dynamic(() => import("./PayrollPanel").then(m => m.PayrollPanel), { loading: () => <p role="status" className="text-sm text-[#b6b6bf]">Cargando módulo…</p> });
const InventoryPanel = dynamic(() => import("./InventoryPanel").then(m => m.InventoryPanel), { loading: () => <p role="status" className="text-sm text-[#b6b6bf]">Cargando módulo…</p> });
const MarketingPanel = dynamic(() => import("./MarketingPanel").then(m => m.MarketingPanel), { loading: () => <p role="status" className="text-sm text-[#b6b6bf]">Cargando módulo…</p> });
const ReportsPanel = dynamic(() => import("./ReportsPanel").then(m => m.ReportsPanel), { loading: () => <p role="status" className="text-sm text-[#b6b6bf]">Cargando módulo…</p> });
import { BranchesPanel } from "./BranchesPanel";
import { ServicesPanel, type ServiceRow } from "./ServicesPanel";
import { BarbersPanel, type BarberItem } from "./BarbersPanel";
import { MembershipsPanel } from "./MembershipsPanel";
import { WalkInPanel } from "./WalkInPanel";
import { WaitlistPanel } from "./WaitlistPanel";
import { GiftCardsPanel } from "./GiftCardsPanel";
const PortfolioPanel = dynamic(() => import("./PortfolioPanel").then(m => m.PortfolioPanel), { loading: () => <p role="status" className="text-sm text-[#b6b6bf]">Cargando módulo…</p> });
const BillingReceiptsPanel = dynamic(() => import("./BillingReceiptsPanel").then(m => m.BillingReceiptsPanel), { loading: () => <p role="status" className="text-sm text-[#b6b6bf]">Cargando módulo…</p> });
import { SchedulesPanel } from "./SchedulesPanel";
import { TenantLocationSettings } from "./TenantLocationSettings";
import { SupportCenterPanel } from "./SupportCenterPanel";
import { OwnerBackupsPanel } from "./OwnerBackupsPanel";

interface AppointmentRow {
  id: string;
  startsAt: string;
  status: string;
  priceCents: number;
  depositCents: number;
  depositStatus: string;
  tipCents: number;
  reviewToken: string;
  barberName: string;
  clientName: string;
  clientPhone: string;
  clientFrequent: boolean;
  serviceId: string;
  serviceName: string;
}

interface ClientRow {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
  notes: string | null;
  preferences: string | null;
  visitsCount: number;
  isFrequent: boolean;
}

interface ReviewRow {
  id: string;
  rating: number;
  comment: string | null;
  moderationStatus: string;
  createdAt: string;
  barberName: string;
  clientName: string;
}

interface SaleRow {
  id: string;
  bookingProductOrderId?: string | null;
  bookingProductCheckoutStatus?: string | null;
  bookingProductFulfilled?: boolean;
  bookingProductAppointmentId?: string | null;
  paymentMethod: string;
  paymentStatus: string;
  paymentLinkUrl: string | null;
  depositAppliedCents: number;
  loyaltyDiscountCents:number;
  serviceSubtotalCents: number;
  productsSubtotalCents: number;
  tipCents: number;
  totalCents: number;
  cashReceivedCents: number | null;
  cashChangeCents: number | null;
  commissionCents: number;
  notes: string | null;
  createdAt: string;
  barberName: string | null;
  clientName: string | null;
}

interface PayoutRow {
  id: string;
  barberName: string;
  servicesCount: number;
  commissionCents: number;
  tipsCents: number;
  totalPayoutCents: number;
  status: string;
  paidAt: string;
}

interface Props {
  cashierUserId: string;
  tenant: {
    id: string;
    slug: string;
    name: string;
    currency: string;
    locale: string;
    timezone: string;
    publicRankingsEnabled: boolean;
    depositRequired: boolean;
    depositPercent: number;
  };
  initialAppointments: AppointmentRow[];
  initialBarbers: BarberItem[];
  initialServices: ServiceRow[];
  initialFrequentClients: number;
  initialRankings: BarberRankingRow[];
  initialReviews: ReviewRow[];
  initialCashSummary: DailyCashSummary;
  initialSales: SaleRow[];
  initialPayrollRows: BarberPayrollRow[];
  initialPayouts: PayoutRow[];
  initialProducts: ProductWithAlert[];
  initialMarketingOverview: {
    program: import("@/modules/loyalty/types").ProgramInput | null;
    rewards: {
      id: string;
      name: string;
      description: string | null;
      pointsRequired: number;
      discountPercent: number;
      minTier:number;
    }[];
    balances: ClientLoyaltyBalance[];
    promos: OffPeakPromoShape[];
    campaigns: {
      id: string;
      name: string;
      type: string;
      channel: string;
      messageBody: string;
      recipientsCount: number;
      status: string;
      sentAt: string;
    }[];
    inactiveClientsCount: number;
  };
  initialBusinessReport: BusinessReport | null;
  commercialEntitlements: CommercialEntitlements;
  commercialUsage?: CommercialUsage | null;
  initialBranchesData: {
    branches: {
      id: string;
      name: string;
      address: string | null;
      phone: string | null;
      isPrimary: boolean;
      isActive: boolean;
    }[];
    maxBranches: number;
    planName: string;
  };
  initialMembershipsOverview: {
    plans: MembershipPlanItem[];
    memberships: ClientMembershipItem[];
    activeMembersCount: number;
    membershipMrrCents: number;
  };
  initialWalkInQueue: {
    entries: WalkInEntryItem[];
    waitingCount: number;
    estimatedNextWaitMinutes: number;
    walkInUrl: string;
    qrDataUrl: string;
  };
  initialWaitlist: WaitlistRow[];
  initialGiftCardsOverview: {
    plans: PackagePlanItem[];
    cards: GiftCardItem[];
    recentRedemptions: GiftCardRedemptionItem[];
  };
  initialFiscalProfile: FiscalProfileView | null;
  initialReceipts: ReceiptListItem[];
  roleMode?: "OWNER" | "RECEPTIONIST";
  employeePermissions?: TenantPermission[];
  allowPaymentOperations?:boolean;
}

type Tab =
  | "agenda"
  | "walkin"
  | "waitlist"
  | "pos"
  | "receipts"
  | "payroll"
  | "inventory"
  | "memberships"
  | "giftcards"
  | "portfolio"
  | "marketing"
  | "reports"
  | "schedules"
  | "barbers"
  | "services"
  | "clients"
  | "rankings"
  | "branches"
  | "settings"
  | "support"
  | "backups"
  | "audit" | "permissions" | "plan";

export function OwnerDashboardClient({
  tenant: initialTenant,
  cashierUserId,
  initialAppointments,
  initialBarbers,
  initialServices,
  initialFrequentClients,
  initialRankings,
  initialReviews,
  initialCashSummary,
  initialSales,
  initialPayrollRows,
  initialPayouts,
  initialProducts,
  initialMarketingOverview,
  initialBusinessReport,
  initialBranchesData,
  initialMembershipsOverview,
  initialWalkInQueue,
  initialWaitlist,
  initialGiftCardsOverview,
  initialFiscalProfile,
  initialReceipts,
  roleMode = "OWNER",
  employeePermissions,
  commercialEntitlements,
  commercialUsage = null,
  allowPaymentOperations=false,
}: Props) {
  const isReception = roleMode === "RECEPTIONIST";
  const [selectedTab, setTab] = useState<Tab>("agenda");
  const allowed = employeePermissions ?? defaultTenantPermissions("RECEPTIONIST");
  const receptionTabs: Partial<Record<Tab, TenantPermission>> = { agenda: "agenda", walkin: "walkin", waitlist: "waitlist", pos: "pos", receipts: "receipts", clients: "clients", memberships: "memberships", giftcards: "giftcards", inventory: "inventory", services: "directory" };
  const isAllowedTab = (id: Tab) => !isReception || (receptionTabs[id] !== undefined && allowed.includes(receptionTabs[id]!));
  const tab = isAllowedTab(selectedTab) ? selectedTab : (Object.keys(receptionTabs) as Tab[]).find(isAllowedTab);

  useEffect(()=>{if(!isReception&&allowPaymentOperations&&new URL(window.location.href).searchParams.has("paymentConnection"))setTab("pos");},[isReception,allowPaymentOperations]);
  const { setMobileNav } = useDashboardMobileNav();
  const [tenant, setTenant] = useState(initialTenant);
  const [appointments, setAppointments] = useState(initialAppointments);
  const [barbers, setBarbers] = useState(initialBarbers);
  const crm = useClientPage<ClientRow>("crm", tab === "clients");
  const [rankings, setRankings] = useState(initialRankings);
  const [reviews, setReviews] = useState(initialReviews);
  const [products, setProducts] = useState(initialProducts);

  const [period, setPeriod] = useState<RankingPeriod>("all");
  const [sortBy, setSortBy] = useState<RankingSortBy>("rating");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Client search & notes editing
  const [editingClientId, setEditingClientId] = useState<string | null>(null);
  const [editNotes, setEditNotes] = useState("");
  const [editPrefs, setEditPrefs] = useState("");

  async function refreshRankings(nextPeriod: RankingPeriod, nextSort: RankingSortBy) {
    setPeriod(nextPeriod);
    setSortBy(nextSort);
    const res = await fetch(`/api/rankings?period=${nextPeriod}&sortBy=${nextSort}`);
    if (res.ok) {
      const data = await res.json();
      setRankings(data.rankings ?? []);
    }
  }

  async function handleAppointmentStatus(id: string, status: string) {
    const res = await fetch(`/api/appointments/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      setAppointments((prev) => prev.map((a) => (a.id === id ? { ...a, status } : a)));
      setStatusMessage(`Cita actualizada a ${status}.`);
    }
  }

  async function handleSaveClient(clientId: string) {
    const res = await fetch("/api/clients", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: clientId, notes: editNotes, preferences: editPrefs }),
    });
    if (res.ok) {
      const data = await res.json();
      crm.update(c => c.id === clientId ? data.client : c);
      setEditingClientId(null);
      setStatusMessage("Notas y preferencias de cliente guardadas.");
    }
  }

  async function handleModerateReview(reviewId: string, status: "PUBLISHED" | "HIDDEN" | "FLAGGED") {
    const res = await fetch(`/api/reviews/${reviewId}/moderate`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      setReviews((prev) =>
        prev.map((r) => (r.id === reviewId ? { ...r, moderationStatus: status } : r)),
      );
      await refreshRankings(period, sortBy);
      setStatusMessage(`Reseña marcada como ${status}.`);
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/tenant/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        publicRankingsEnabled: tenant.publicRankingsEnabled,
        depositRequired: tenant.depositRequired,
        depositPercent: tenant.depositPercent,
      }),
    });
    if (res.ok) {
      setStatusMessage("Configuración de la barbería actualizada.");
    }
  }

  const lowStockCount = products.filter((p) => p.isLowStock).length;

  async function refreshInventoryAndAppointments() {
    const [invRes, apptRes] = await Promise.all([
      fetch("/api/inventory"),
      fetch("/api/appointments"),
    ]);
    if (invRes.ok) {
      const invData = await invRes.json();
      setProducts(invData.products ?? []);
    }
    if (apptRes.ok) {
      const apptData = await apptRes.json();
      setAppointments(apptData.appointments ?? []);
    }
  }

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: "agenda", label: "Agenda", icon: <Calendar className="h-4 w-4" /> },
    { id: "walkin", label: "Fila Walk-in", icon: <QrCode className="h-4 w-4" /> },
    { id: "waitlist", label: "Lista de Espera", icon: <BellRing className="h-4 w-4" /> },
    { id: "pos", label: "Caja y Pagos", icon: <Receipt className="h-4 w-4" /> },
    { id: "receipts", label: "Facturación & Tickets", icon: <FileText className="h-4 w-4" /> },
    { id: "payroll", label: "Comisiones y Nómina", icon: <Wallet className="h-4 w-4" /> },
    {
      id: "inventory",
      label: lowStockCount > 0 ? `Inventario (${lowStockCount} bajo)` : "Inventario",
      icon: <Package className="h-4 w-4" />,
    },
    { id: "memberships", label: "Club VIP", icon: <Crown className="h-4 w-4" /> },
    { id: "giftcards", label: "Gift Cards & Paquetes", icon: <Gift className="h-4 w-4" /> },
    { id: "portfolio", label: "Portafolio", icon: <Camera className="h-4 w-4" /> },
    { id: "marketing", label: "Marketing y Puntos", icon: <Megaphone className="h-4 w-4" /> },
    { id: "reports", label: commercialEntitlements.business_reports ? "Reportes" : "Reportes · bloqueado", icon: <BarChart3 className="h-4 w-4" /> },
    { id: "schedules", label: "Horarios", icon: <Clock className="h-4 w-4" /> },
    { id: "barbers", label: "Equipo (Barberos y Recepción)", icon: <Scissors className="h-4 w-4" /> },
    { id: "services", label: isReception ? "Directorio y servicios" : "Servicios", icon: <Sparkles className="h-4 w-4" /> },
    { id: "clients", label: "CRM Clientes", icon: <Users className="h-4 w-4" /> },
    { id: "rankings", label: "Ranking & Reseñas", icon: <Star className="h-4 w-4" /> },
    { id: "branches", label: "Sucursales", icon: <Building2 className="h-4 w-4" /> },
    { id: "settings", label: "Configuración", icon: <Settings className="h-4 w-4" /> },
    ...(!isReception ? [{ id: "backups" as const, label: "Respaldos y datos", icon: <Database className="h-4 w-4" /> }] : []),
    ...(!isReception ? [{ id: "plan" as const, label: "Mi plan y consumo", icon: <Wallet className="h-4 w-4" /> }] : []),
    ...(!isReception ? [{ id: "permissions" as const, label: "Permisos del equipo", icon: <Users className="h-4 w-4" /> }] : []),
    ...(!isReception ? [{ id: "audit" as const, label: "Registro de actividad", icon: <FileText className="h-4 w-4" /> }] : []),
    ...(!isReception ? [{ id: "support" as const, label: "Soporte Vorantheus", icon: <Headphones className="h-4 w-4" /> }] : []),
  ];

  useEffect(() => {
    const mobileGroups: { title: string; ids: Tab[] }[] = isReception
      ? [
          { title: "Operación diaria", ids: ["agenda", "walkin", "waitlist"] },
          { title: "Caja y atención", ids: ["pos", "receipts", "clients", "memberships", "giftcards", "inventory", "services"] },
        ]
      : [
          { title: "Operación diaria", ids: ["agenda", "walkin", "waitlist"] },
          { title: "Caja y finanzas", ids: ["pos", "receipts", "inventory"] },
          {
            title: "Clientes y crecimiento",
            ids: ["clients", "memberships", "giftcards", "marketing", "portfolio", "rankings"],
          },
          {
            title: "Equipo y servicios",
            ids: ["schedules", "barbers", "services", "payroll", "branches"],
          },
          {
            title: "Administración",
            ids: ["reports", "settings", "backups", "permissions", "audit", "plan", "support"],
          },
        ];

    setMobileNav({
      activeId: tab ?? "",
      onSelect: (id) => {
        if (!isAllowedTab(id as Tab) || !tabs.some(t => t.id === id)) return;
        setTab(id as Tab);
        if (typeof window !== "undefined") {
          window.scrollTo({ top: 0, behavior: "instant" });
        }
      },
      groups: mobileGroups.map((g) => ({
        title: g.title,
        items: g.ids
          .filter(isAllowedTab)
          .map((id) => tabs.find((t) => t.id === id))
          .filter((item): item is NonNullable<typeof item> => Boolean(item)),
      })).filter(g => g.items.length > 0),
    });

    return () => setMobileNav(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, lowStockCount, isReception, employeePermissions, commercialEntitlements.business_reports, setMobileNav]);

  return (
    <div className="space-y-6">
      {!isReception && <SupportActivityBell staff={false} onOpen={() => setTab("support")} />}
      {!tab && <p className="surface-card rounded-xl p-5">No tienes módulos operativos habilitados. Consulta al propietario.</p>}
      {/* Owner KPI summary is visible on the daily agenda only. */}
      {!isReception && tab === "agenda" && <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <div className="dashboard-kpi">
          <p className="text-xs font-medium text-[#86868b]">Citas registradas</p>
          <p className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums mt-1">
            {appointments.length}
          </p>
        </div>
        <div className="dashboard-kpi">
          <p className="text-xs font-medium text-[#86868b]">Barberos activos</p>
          <p className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums mt-1">
            {barbers.filter((b) => b.isActive).length}
          </p>
        </div>
        <div className="dashboard-kpi">
          <p className="text-xs font-medium text-[#86868b]">Clientes frecuentes</p>
          <p className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#d4b06a] tabular-nums mt-1">
            {initialFrequentClients}
          </p>
        </div>
        <div className="dashboard-kpi">
          <p className="text-xs font-medium text-[#86868b]">Reseñas publicadas</p>
          <p className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em] text-[#f5f5f7] tabular-nums mt-1">
            {reviews.filter((r) => r.moderationStatus === "PUBLISHED").length}
          </p>
        </div>
      </div>}

      {statusMessage && (
        <div className="border-y border-[#d4b06a]/30 bg-[#d4b06a]/[0.07] px-4 py-3 text-xs text-[#e6c88a] flex items-center justify-between">
          <span>{statusMessage}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-xs font-medium underline underline-offset-2"
          >
            Cerrar
          </button>
        </div>
      )}

      {/* TAB: AGENDA */}
      {tab === "agenda" && (
        <section className="surface-card rounded-xl overflow-hidden">
          <div className="px-4 sm:px-6 py-4 border-b border-white/[0.08] flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="font-serif text-xl font-semibold">Agenda Interna</h2>
            <span className="text-xs text-[#a19d94]">
              Al completar una cita, se actualiza el contador de visitas y se habilita el enlace de reseña
            </span>
          </div>
          <div className="overflow-x-auto" role="region" aria-label="Citas de la agenda (desplazable)" tabIndex={0}>
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-[#a19d94] border-b border-white/[0.08] bg-white/[0.02]">
                <tr>
                  <th scope="col" className="py-3 px-4">Fecha / Hora</th>
                  <th scope="col" className="py-3 px-4">Cliente</th>
                  <th scope="col" className="py-3 px-4">Servicio & Barbero</th>
                  <th scope="col" className="py-3 px-4">Tarifa</th>
                  <th scope="col" className="py-3 px-4">Estado</th>
                  <th scope="col" className="py-3 px-4">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {appointments.map((appt) => (
                  <tr key={appt.id} className="hover:bg-white/[0.02]">
                    <td className="py-3.5 px-4 whitespace-nowrap text-xs">
                      {new Intl.DateTimeFormat(tenant.locale, { dateStyle: "medium", timeStyle: "short", timeZone: tenant.timezone || "UTC" }).format(new Date(appt.startsAt))}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="font-medium text-[#f4f1ea] flex items-center gap-2">
                        {appt.clientName}
                        {appt.clientFrequent && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#c9a45c]/15 text-[#dfbe7a] border border-[#c9a45c]/30">
                            Frecuente
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-[#a19d94]">{appt.clientPhone}</div>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="text-[#f4f1ea]">{appt.serviceName}</div>
                      <div className="text-xs text-[#a19d94]">{appt.barberName}</div>
                    </td>
                    <td className="py-3.5 px-4 text-[#c9a45c] font-medium">
                      {formatCurrency(appt.priceCents, tenant.currency, tenant.locale)}
                    </td>
                    <td className="py-3.5 px-4">
                      <span className="text-xs px-2 py-1 rounded bg-white/[0.05] border border-white/10">
                        {appt.status}
                      </span>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex flex-wrap gap-1.5">
                        {appt.status !== "COMPLETED" && appt.status !== "CANCELLED" && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleAppointmentStatus(appt.id, "COMPLETED")}
                              className="px-2.5 py-1 rounded text-xs bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25"
                            >
                              Completar
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAppointmentStatus(appt.id, "NO_SHOW")}
                              className="px-2.5 py-1 rounded text-xs bg-amber-500/15 text-amber-300 border border-amber-500/30"
                            >
                              No-Show
                            </button>
                          </>
                        )}
                        {appt.status === "COMPLETED" && (
                          <Link
                            href={`/b/${tenant.slug}/review/${appt.reviewToken}`}
                            className="px-2.5 py-1 rounded text-xs btn-ghost text-[#c9a45c]"
                          >
                            Link reseña
                          </Link>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB: SCHEDULES (BARBERSHOP OPENING HOURS + BARBER SHIFTS) */}
      {tab === "schedules" && !isReception && <SchedulesPanel barbers={barbers} />}

      {/* TAB: BARBERS & RECEPTION TEAM */}
      {tab === "barbers" && !isReception && (
        <BarbersPanel
          tenantSlug={tenant.slug}
          branches={initialBranchesData.branches}
          initialBarbers={barbers}
          onBarbersChanged={setBarbers}
        />
      )}

      {/* TAB: SERVICES */}
      {tab === "services" && isReception && <section className="surface-card rounded-xl p-5 space-y-5">
        <h2 className="text-xl font-semibold">Directorio y servicios</h2>
        <div><h3 className="font-medium mb-2">Equipo activo</h3><div className="space-y-2">{barbers.filter(b => b.isActive).map(b => <p className="text-sm" key={b.id}>{b.displayName} · {b.specialty}</p>)}</div></div>
        <div><h3 className="font-medium mb-2">Servicios activos</h3><div className="space-y-2">{initialServices.filter(s => s.isActive).map(s => <p className="text-sm" key={s.id}>{s.name} · {s.durationMinutes} min · {formatCurrency(s.priceCents, tenant.currency, tenant.locale)}</p>)}</div></div>
        <div><h3 className="font-medium mb-2">Sucursales</h3><div className="space-y-2">{initialBranchesData.branches.filter(b => b.isActive).map(b => <p className="text-sm" key={b.id}>{b.name} {b.address ? "· " + b.address : ""}</p>)}</div></div>
      </section>}
      {tab === "services" && !isReception && (
        <ServicesPanel
          currency={tenant.currency}
          locale={tenant.locale}
          initialServices={initialServices}
        />
      )}

      {/* TAB: CRM CLIENTS */}
      {tab === "clients" && (
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <input
              value={crm.query}
              maxLength={180}
              onChange={(e) => { setEditingClientId(null); crm.search(e.target.value); }}
              placeholder="Buscar cliente por nombre, teléfono o correo..."
              className="input-dark rounded-md px-4 py-2 text-sm w-full max-w-md"
            />
            <span className="text-xs text-[#a19d94]">{crm.clients.length} clientes en esta página</span>
          </div>

          {crm.loading && <p role="status">Buscando clientes…</p>}
          {crm.error && <p role="alert">{crm.error} <button type="button" onClick={crm.refresh} className="btn-ghost">Reintentar</button></p>}
          {!crm.loading && !crm.error && crm.clients.length === 0 && <p>No hay clientes que coincidan.</p>}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {crm.clients.map((client) => {
              const isEditing = editingClientId === client.id;
              return (
                <div key={client.id} className="surface-card rounded-lg p-5 space-y-3">
                  <div className="flex items-start justify-between">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="font-medium text-[#f4f1ea]">{client.fullName}</h3>
                        {client.isFrequent && (
                          <span className="text-[10px] px-2 py-0.5 rounded bg-[#c9a45c]/15 text-[#dfbe7a] border border-[#c9a45c]/30">
                            Cliente Frecuente ({client.visitsCount} visitas)
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[#a19d94] mt-0.5">
                        {client.phone} {client.email ? `· ${client.email}` : ""}
                      </p>
                    </div>
                    {!isEditing && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingClientId(client.id);
                          setEditNotes(client.notes ?? "");
                          setEditPrefs(client.preferences ?? "");
                        }}
                        className="text-xs text-[#c9a45c] hover:underline"
                      >
                        Editar notas
                      </button>
                    )}
                  </div>

                  {isEditing ? (
                    <div className="space-y-2.5 pt-2 border-t border-white/[0.08]">
                      <textarea
                        rows={2}
                        value={editNotes}
                        onChange={(e) => setEditNotes(e.target.value)}
                        placeholder="Notas de corte..."
                        className="input-dark w-full rounded px-3 py-1.5 text-xs"
                      />
                      <textarea
                        rows={2}
                        value={editPrefs}
                        onChange={(e) => setEditPrefs(e.target.value)}
                        placeholder="Preferencias (bebida, estilo)..."
                        className="input-dark w-full rounded px-3 py-1.5 text-xs"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => handleSaveClient(client.id)}
                          className="btn-gold px-3 py-1.5 rounded text-xs flex items-center gap-1"
                        >
                          <Check className="h-3.5 w-3.5" />
                          Guardar
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingClientId(null)}
                          className="btn-ghost px-3 py-1.5 rounded text-xs"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs text-[#a19d94] space-y-1 pt-2 border-t border-white/[0.06]">
                      <p>
                        <strong className="text-[#f4f1ea]">Notas:</strong>{" "}
                        {client.notes || "Sin notas"}
                      </p>
                      <p>
                        <strong className="text-[#f4f1ea]">Preferencias:</strong>{" "}
                        {client.preferences || "Sin preferencias registradas"}
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex items-center gap-3 text-sm">
            <button type="button" disabled={crm.loading || crm.page === 1} onClick={() => { setEditingClientId(null); crm.previous(); }} className="btn-ghost px-3 py-2 disabled:opacity-40">Anterior</button>
            <span>Página {crm.page}</span>
            <button type="button" disabled={crm.loading || !crm.hasNext} onClick={() => { setEditingClientId(null); crm.next(); }} className="btn-ghost px-3 py-2 disabled:opacity-40">Siguiente</button>
          </div>
        </section>
      )}

      {/* TAB: RANKINGS & MODERATION */}
      {tab === "rankings" && (
        <div className="space-y-8">
          <section className="surface-card rounded-xl p-6">
            <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
              <div>
                <h2 className="font-serif text-2xl font-semibold">Ranking de Barberos</h2>
                <p className="text-xs text-[#a19d94]">
                  Filtra por periodo y criterio de rendimiento.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <select
                  value={period}
                  onChange={(e) => refreshRankings(e.target.value as RankingPeriod, sortBy)}
                  className="input-dark rounded-md px-3 py-1.5 text-xs"
                >
                  <option value="week">Última semana</option>
                  <option value="month">Último mes</option>
                  <option value="all">Histórico</option>
                </select>
                <select
                  value={sortBy}
                  onChange={(e) => refreshRankings(period, e.target.value as RankingSortBy)}
                  className="input-dark rounded-md px-3 py-1.5 text-xs"
                >
                  <option value="rating">Ordenar: Calificación</option>
                  <option value="services">Ordenar: Servicios</option>
                  <option value="revenue">Ordenar: Ingresos</option>
                  <option value="tips">Ordenar: Propinas</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-[#a19d94] border-b border-white/[0.08]">
                  <tr>
                    <th className="py-2.5 px-3">#</th>
                    <th className="py-2.5 px-3">Barbero</th>
                    <th className="py-2.5 px-3">Calificación</th>
                    <th className="py-2.5 px-3">Reseñas</th>
                    <th className="py-2.5 px-3">Servicios</th>
                    <th className="py-2.5 px-3">Ingresos</th>
                    <th className="py-2.5 px-3">Propinas</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {rankings.map((row, idx) => (
                    <tr key={row.barberId}>
                      <td className="py-3 px-3 font-semibold text-[#c9a45c]">#{idx + 1}</td>
                      <td className="py-3 px-3">
                        <div className="font-medium text-[#f4f1ea]">{row.displayName}</div>
                        <div className="text-xs text-[#a19d94]">{row.specialty}</div>
                      </td>
                      <td className="py-3 px-3 font-semibold text-[#dfbe7a]">
                        ★ {row.averageRating > 0 ? row.averageRating.toFixed(2) : "—"}
                      </td>
                      <td className="py-3 px-3">{row.reviewsCount}</td>
                      <td className="py-3 px-3">{row.servicesCount}</td>
                      <td className="py-3 px-3">
                        {formatCurrency(row.revenueCents, tenant.currency, tenant.locale)}
                      </td>
                      <td className="py-3 px-3 text-[#c9a45c]">
                        {formatCurrency(row.tipsCents, tenant.currency, tenant.locale)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="surface-card rounded-xl p-6">
            <h3 className="font-serif text-xl font-semibold mb-4">Moderación de Reseñas</h3>
            <div className="space-y-3">
              {reviews.map((rev) => (
                <div
                  key={rev.id}
                  className="rounded-lg border border-white/[0.08] bg-[#0d0d11] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div>
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-[#dfbe7a]">{"★".repeat(rev.rating)}</span>
                      <span className="text-[#f4f1ea] font-medium">{rev.barberName}</span>
                      <span className="text-[#a19d94]">por {rev.clientName}</span>
                      <span className="px-2 py-0.5 rounded bg-white/[0.06] text-[10px]">
                        {rev.moderationStatus}
                      </span>
                    </div>
                    <p className="text-sm text-[#a19d94] mt-1.5">
                      {rev.comment || "Sin comentario escrito."}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleModerateReview(rev.id, "PUBLISHED")}
                      className="btn-ghost px-2.5 py-1.5 rounded text-xs flex items-center gap-1"
                    >
                      <Eye className="h-3.5 w-3.5" /> Publicar
                    </button>
                    <button
                      type="button"
                      onClick={() => handleModerateReview(rev.id, "HIDDEN")}
                      className="btn-ghost px-2.5 py-1.5 rounded text-xs flex items-center gap-1"
                    >
                      <EyeOff className="h-3.5 w-3.5" /> Ocultar
                    </button>
                    <button
                      type="button"
                      onClick={() => handleModerateReview(rev.id, "FLAGGED")}
                      className="btn-ghost px-2.5 py-1.5 rounded text-xs flex items-center gap-1 text-amber-300"
                    >
                      <Flag className="h-3.5 w-3.5" /> Marcar
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {tab === "plan" && !isReception && <><CommercialUsagePanel initialUsage={commercialUsage} initialEntitlements={commercialEntitlements} /><OwnerSaasBillingPanel /></>}
      {tab === "permissions" && !isReception && <TeamPermissionsPanel />}
      {tab === "audit" && !isReception && <TenantAuditPanel />}

      {/* TAB: VORANTHEUS SUPPORT */}
      {tab === "support" && !isReception && <SupportCenterPanel />}
      {tab === "backups" && !isReception && <OwnerBackupsPanel tenantName={tenant.name} />}

      {/* TAB: SETTINGS */}
      {tab === "settings" && (
        <form onSubmit={handleSaveSettings} className="surface-card rounded-xl p-6 max-w-xl space-y-5">
          <h2 className="font-serif text-2xl font-semibold">Reglas de Reserva y Visibilidad</h2>

          <label className="flex items-center justify-between gap-4 py-2 border-b border-white/[0.08]">
            <div>
              <span className="block text-sm font-medium">Ranking público en portal de clientes</span>
              <span className="text-xs text-[#a19d94]">
                Muestra estrellas y ranking de barberos en /b/{tenant.slug}
              </span>
            </div>
            <input
              type="checkbox"
              checked={tenant.publicRankingsEnabled}
              onChange={(e) =>
                setTenant((prev) => ({ ...prev, publicRankingsEnabled: e.target.checked }))
              }
              className="h-4 w-4 accent-[#c9a45c]"
            />
          </label>

          <label className="flex items-center justify-between gap-4 py-2 border-b border-white/[0.08]">
            <div>
              <span className="block text-sm font-medium">Anticipo / depósito anti no-show</span>
              <span className="text-xs text-[#a19d94]">
                Solicita un porcentaje de anticipo al confirmar reservas online
              </span>
            </div>
            <input
              type="checkbox"
              checked={tenant.depositRequired}
              onChange={(e) =>
                setTenant((prev) => ({ ...prev, depositRequired: e.target.checked }))
              }
              className="h-4 w-4 accent-[#c9a45c]"
            />
          </label>

          {tenant.depositRequired && (
            <div>
              <label className="block text-xs text-[#a19d94] mb-1">Porcentaje de anticipo (%)</label>
              <input
                type="number"
                min={5}
                max={100}
                value={tenant.depositPercent}
                onChange={(e) =>
                  setTenant((prev) => ({ ...prev, depositPercent: Number(e.target.value) }))
                }
                className="input-dark rounded-md px-3 py-2 text-sm w-32"
              />
            </div>
          )}

          <button type="submit" className="btn-gold px-5 py-2.5 rounded-full text-sm">
            Guardar configuración
          </button>
        </form>
      )}
      {tab === "settings" && !isReception && <TenantLocationSettings />}

      {/* TAB: POS / CAJA */}
      {tab === "pos" && (
        <PosPanel
          allowBookingRecovery={!isReception}
          tenantId={tenant.id}
          cashierUserId={cashierUserId}
          currency={tenant.currency}
          locale={tenant.locale}
          initialSummary={initialCashSummary}
          initialSales={initialSales}
          appointments={appointments}
          barbers={barbers}
          products={products}
          services={initialServices}
          onDataChanged={refreshInventoryAndAppointments}
        />
      )}

      {tab==="pos"&&!isReception&&allowPaymentOperations&&<PaymentOperationsPanel currency={tenant.currency} locale={tenant.locale} onDataChanged={refreshInventoryAndAppointments}/>}
      {/* TAB: PAYROLL / COMISIONES */}
      {tab === "payroll" && (
        <PayrollPanel
          currency={tenant.currency}
          locale={tenant.locale}
          initialRows={initialPayrollRows}
          initialPayouts={initialPayouts}
        />
      )}

      {/* TAB: INVENTORY */}
      {tab === "inventory" && isReception && <section className="surface-card rounded-xl p-5 space-y-3">
        <h2 className="text-xl font-semibold">Inventario · consulta</h2>
        {products.length === 0 && <p className="text-sm text-[#a19d94]">Sin productos registrados.</p>}
        <div className="overflow-x-auto"><table className="w-full text-sm text-left"><thead className="text-[#a19d94]"><tr><th className="p-2">Producto</th><th className="p-2">Existencias</th><th className="p-2">Precio</th></tr></thead>
        <tbody className="divide-y divide-white/10">{products.map(p => <tr key={p.id}><td className="p-2">{p.name}{!p.isActive && " (Inactivo)"}</td><td className="p-2">{p.stockQuantity}{p.isLowStock && " · Bajo"}</td><td className="p-2">{formatCurrency(p.priceCents, tenant.currency, tenant.locale)}</td></tr>)}</tbody></table></div>
      </section>}
      {tab === "inventory" && !isReception && (
        <InventoryPanel
          currency={tenant.currency}
          locale={tenant.locale}
          initialProducts={products}
          onInventoryUpdated={setProducts}
        />
      )}

      {/* TAB: MARKETING & LOYALTY */}
      {tab === "marketing" && (
        <MarketingPanel
          locale={tenant.locale}
          initialOverview={initialMarketingOverview}
          entitlements={commercialEntitlements}
        />
      )}

      {/* TAB: REPORTS */}
      {tab === "reports" && !commercialEntitlements.business_reports && <section className="surface-card rounded-xl p-6"><h2 className="text-xl font-semibold">Reportes avanzados no incluidos</h2><p className="mt-2 text-sm text-[#a19d94]">Consulta tu plan para habilitar reportes avanzados. Las ventas y los registros históricos se conservan.</p><button type="button" className="btn-gold rounded-lg px-4 py-2 mt-4 text-sm" onClick={() => setTab("plan")}>Ver mi plan</button></section>}
      {tab === "reports" && commercialEntitlements.business_reports && initialBusinessReport && (
        <ReportsPanel
          currency={tenant.currency}
          locale={tenant.locale}
          initialReport={initialBusinessReport}
        />
      )}

      {/* TAB: MULTI-BRANCH */}
      {tab === "branches" && (
        <BranchesPanel
          initialBranches={initialBranchesData.branches}
          maxBranches={initialBranchesData.maxBranches}
          planName={initialBranchesData.planName}
        />
      )}

      {/* TAB: VIP MEMBERSHIPS */}
      {tab === "memberships" && (
        <MembershipsPanel
          currency={tenant.currency}
          locale={tenant.locale}
          initialOverview={initialMembershipsOverview}
          allowNew={!isReception && commercialEntitlements.memberships}
        />
      )}

      {/* TAB: WALK-IN QUEUE */}
      {tab === "walkin" && (
        <WalkInPanel tenantSlug={tenant.slug} initialQueue={initialWalkInQueue} />
      )}

      {/* TAB: SMART WAITLIST */}
      {tab === "waitlist" && <WaitlistPanel initialEntries={initialWaitlist} />}

      {/* TAB: GIFT CARDS & PREPAID PACKAGES */}
      {tab === "giftcards" && (
        <GiftCardsPanel
          currency={tenant.currency}
          locale={tenant.locale}
          services={initialServices}
          initialOverview={initialGiftCardsOverview}
          allowNew={!isReception && commercialEntitlements.giftcards}
        />
      )}

      {/* TAB: BARBER PORTFOLIO */}
      {tab === "portfolio" && (
        <PortfolioPanel
          key={tenant.id}
          barbers={barbers}
          services={initialServices}
        />
      )}

      {/* TAB: CFDI 4.0 & THERMAL RECEIPTS */}
      {tab === "receipts" && (
        <BillingReceiptsPanel
          currency={tenant.currency}
          locale={tenant.locale}
          sales={initialSales.filter((sale) => sale.paymentStatus === "PAID")}
          initialFiscalProfile={initialFiscalProfile}
          initialReceipts={initialReceipts}
        />
      )}
    </div>
  );
}
