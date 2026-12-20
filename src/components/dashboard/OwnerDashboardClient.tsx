"use client";

import { useState } from "react";
import Link from "next/link";
import {
  BarChart3,
  BellRing,
  Building2,
  Calendar,
  Camera,
  Check,
  Crown,
  Eye,
  EyeOff,
  FileText,
  Flag,
  Gift,
  Megaphone,
  Menu,
  Package,
  QrCode,
  Receipt,
  Scissors,
  Settings,
  Sparkles,
  Star,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { formatCurrency } from "@/lib/format";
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
import type { PortfolioItemView } from "@/modules/portfolio/service";
import type { FiscalProfileView, ReceiptListItem } from "@/modules/receipts/service";
import { PosPanel } from "./PosPanel";
import { PayrollPanel } from "./PayrollPanel";
import { InventoryPanel } from "./InventoryPanel";
import { MarketingPanel } from "./MarketingPanel";
import { ReportsPanel } from "./ReportsPanel";
import { BranchesPanel } from "./BranchesPanel";
import { ServicesPanel, type ServiceRow } from "./ServicesPanel";
import { BarbersPanel, type BarberItem } from "./BarbersPanel";
import { MembershipsPanel } from "./MembershipsPanel";
import { WalkInPanel } from "./WalkInPanel";
import { WaitlistPanel } from "./WaitlistPanel";
import { GiftCardsPanel } from "./GiftCardsPanel";
import { PortfolioPanel } from "./PortfolioPanel";
import { BillingReceiptsPanel } from "./BillingReceiptsPanel";

interface AppointmentRow {
  id: string;
  startsAt: string;
  status: string;
  priceCents: number;
  tipCents: number;
  reviewToken: string;
  barberName: string;
  clientName: string;
  clientPhone: string;
  clientFrequent: boolean;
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
  paymentMethod: string;
  paymentLinkUrl: string | null;
  serviceSubtotalCents: number;
  productsSubtotalCents: number;
  tipCents: number;
  totalCents: number;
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
  tenant: {
    id: string;
    slug: string;
    name: string;
    currency: string;
    locale: string;
    publicRankingsEnabled: boolean;
    depositRequired: boolean;
    depositPercent: number;
  };
  initialAppointments: AppointmentRow[];
  initialBarbers: BarberItem[];
  initialServices: ServiceRow[];
  initialClients: ClientRow[];
  initialRankings: BarberRankingRow[];
  initialReviews: ReviewRow[];
  initialCashSummary: DailyCashSummary;
  initialSales: SaleRow[];
  initialPayrollRows: BarberPayrollRow[];
  initialPayouts: PayoutRow[];
  initialProducts: ProductWithAlert[];
  initialMarketingOverview: {
    rewards: {
      id: string;
      name: string;
      description: string | null;
      pointsRequired: number;
      discountPercent: number;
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
  initialBusinessReport: BusinessReport;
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
  initialPortfolioItems: PortfolioItemView[];
  initialFiscalProfile: FiscalProfileView | null;
  initialReceipts: ReceiptListItem[];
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
  | "barbers"
  | "services"
  | "clients"
  | "rankings"
  | "branches"
  | "settings";

export function OwnerDashboardClient({
  tenant: initialTenant,
  initialAppointments,
  initialBarbers,
  initialServices,
  initialClients,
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
  initialPortfolioItems,
  initialFiscalProfile,
  initialReceipts,
}: Props) {
  const [tab, setTab] = useState<Tab>("agenda");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [tenant, setTenant] = useState(initialTenant);
  const [appointments, setAppointments] = useState(initialAppointments);
  const [barbers, setBarbers] = useState(initialBarbers);
  const [clients, setClients] = useState(initialClients);
  const [rankings, setRankings] = useState(initialRankings);
  const [reviews, setReviews] = useState(initialReviews);
  const [products, setProducts] = useState(initialProducts);

  const [period, setPeriod] = useState<RankingPeriod>("all");
  const [sortBy, setSortBy] = useState<RankingSortBy>("rating");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Client search & notes editing
  const [clientQuery, setClientQuery] = useState("");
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
      setClients((prev) => prev.map((c) => (c.id === clientId ? data.client : c)));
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

  const filteredClients = clients.filter((c) => {
    const q = clientQuery.toLowerCase();
    return (
      c.fullName.toLowerCase().includes(q) ||
      c.phone.toLowerCase().includes(q) ||
      (c.email ?? "").toLowerCase().includes(q)
    );
  });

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
    { id: "reports", label: "Reportes", icon: <BarChart3 className="h-4 w-4" /> },
    { id: "barbers", label: "Barberos", icon: <Scissors className="h-4 w-4" /> },
    { id: "services", label: "Servicios", icon: <Sparkles className="h-4 w-4" /> },
    { id: "clients", label: "CRM Clientes", icon: <Users className="h-4 w-4" /> },
    { id: "rankings", label: "Ranking & Reseñas", icon: <Star className="h-4 w-4" /> },
    { id: "branches", label: "Sucursales", icon: <Building2 className="h-4 w-4" /> },
    { id: "settings", label: "Configuración", icon: <Settings className="h-4 w-4" /> },
  ];

  const activeTabMeta = tabs.find((t) => t.id === tab) ?? tabs[0];

  const mobileGroups: { title: string; ids: Tab[] }[] = [
    { title: "Operación Diaria", ids: ["agenda", "walkin", "waitlist"] },
    { title: "Caja y Finanzas", ids: ["pos", "receipts", "payroll", "inventory"] },
    {
      title: "Crecimiento y Clientes",
      ids: ["memberships", "giftcards", "portfolio", "marketing", "clients", "rankings"],
    },
    { title: "Negocio y Equipo", ids: ["reports", "barbers", "services", "branches", "settings"] },
  ];

  function selectTab(nextTab: Tab) {
    setTab(nextTab);
    setMobileNavOpen(false);
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  return (
    <div className="space-y-6">
      {/* KPI summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="surface-card rounded-lg p-5">
          <p className="text-xs text-[#a19d94]">Citas registradas</p>
          <p className="font-serif text-3xl font-semibold mt-1">{appointments.length}</p>
        </div>
        <div className="surface-card rounded-lg p-5">
          <p className="text-xs text-[#a19d94]">Barberos activos</p>
          <p className="font-serif text-3xl font-semibold mt-1">
            {barbers.filter((b) => b.isActive).length}
          </p>
        </div>
        <div className="surface-card rounded-lg p-5">
          <p className="text-xs text-[#a19d94]">Clientes frecuentes</p>
          <p className="font-serif text-3xl font-semibold text-[#c9a45c] mt-1">
            {clients.filter((c) => c.isFrequent).length}
          </p>
        </div>
        <div className="surface-card rounded-lg p-5">
          <p className="text-xs text-[#a19d94]">Reseñas publicadas</p>
          <p className="font-serif text-3xl font-semibold mt-1">
            {reviews.filter((r) => r.moderationStatus === "PUBLISHED").length}
          </p>
        </div>
      </div>

      {statusMessage && (
        <div className="rounded-md border border-[#c9a45c]/35 bg-[#c9a45c]/10 px-4 py-2.5 text-xs text-[#dfbe7a] flex items-center justify-between">
          <span>{statusMessage}</span>
          <button type="button" onClick={() => setStatusMessage(null)} className="underline">
            Cerrar
          </button>
        </div>
      )}

      {/* Mobile PWA Hamburger Section Bar */}
      <div className="lg:hidden sticky top-16 z-20 -mx-4 px-4 py-2.5 bg-[#09090b]/95 backdrop-blur-md border-y border-white/[0.08] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0 text-sm font-medium text-[#f4f1ea]">
          <span className="text-[#c9a45c] shrink-0">{activeTabMeta.icon}</span>
          <span className="truncate">{activeTabMeta.label}</span>
        </div>
        <button
          type="button"
          onClick={() => setMobileNavOpen(true)}
          aria-label="Abrir menú de módulos"
          className="btn-gold px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 shrink-0"
        >
          <Menu className="h-4 w-4" />
          Menú
        </button>
      </div>

      {/* Mobile PWA Slide-Over Modules Drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm lg:hidden flex"
          onClick={() => setMobileNavOpen(false)}
        >
          <div
            className="w-80 max-w-[85vw] h-full bg-[#0d0d11] border-r border-white/[0.08] flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
              <div>
                <p className="font-serif text-lg font-semibold text-[#f4f1ea]">{tenant.name}</p>
                <p className="text-[11px] uppercase tracking-[0.16em] text-[#c9a45c]">
                  Módulos de gestión
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Cerrar menú de módulos"
                className="h-8 w-8 rounded-md border border-white/15 flex items-center justify-center text-[#a19d94] hover:text-[#f4f1ea]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <nav className="flex-1 overflow-y-auto p-4 space-y-5">
              {mobileGroups.map((group) => (
                <div key={group.title} className="space-y-1.5">
                  <p className="px-2 text-[10px] uppercase tracking-[0.18em] text-[#a19d94] font-semibold">
                    {group.title}
                  </p>
                  {group.ids.map((id) => {
                    const item = tabs.find((t) => t.id === id);
                    if (!item) return null;
                    const active = tab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => selectTab(item.id)}
                        className={`w-full px-3 py-2.5 rounded-lg text-xs font-medium flex items-center gap-2.5 transition-colors text-left ${
                          active
                            ? "bg-[#c9a45c] text-[#09090b] font-semibold"
                            : "text-[#f4f1ea] hover:bg-white/[0.05]"
                        }`}
                      >
                        <span className={active ? "text-[#09090b]" : "text-[#c9a45c]"}>
                          {item.icon}
                        </span>
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>
          </div>
        </div>
      )}

      {/* Desktop Navigation Tabs */}
      <div className="hidden lg:flex flex-wrap gap-2 border-b border-white/[0.08] pb-3">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 rounded-md text-xs font-medium flex items-center gap-2 transition-colors ${
              tab === t.id
                ? "bg-[#c9a45c] text-[#09090b] font-semibold"
                : "btn-ghost text-[#a19d94]"
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB: AGENDA */}
      {tab === "agenda" && (
        <section className="surface-card rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between">
            <h2 className="font-serif text-xl font-semibold">Agenda Interna</h2>
            <span className="text-xs text-[#a19d94]">
              Al completar una cita, se actualiza el contador de visitas y se habilita el enlace de reseña
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-[#a19d94] border-b border-white/[0.08] bg-white/[0.02]">
                <tr>
                  <th className="py-3 px-4">Fecha / Hora</th>
                  <th className="py-3 px-4">Cliente</th>
                  <th className="py-3 px-4">Servicio & Barbero</th>
                  <th className="py-3 px-4">Tarifa</th>
                  <th className="py-3 px-4">Estado</th>
                  <th className="py-3 px-4">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {appointments.map((appt) => (
                  <tr key={appt.id} className="hover:bg-white/[0.02]">
                    <td className="py-3.5 px-4 whitespace-nowrap text-xs">
                      {new Date(appt.startsAt).toLocaleString(tenant.locale)}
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

      {/* TAB: BARBERS */}
      {tab === "barbers" && (
        <BarbersPanel initialBarbers={barbers} onBarbersChanged={setBarbers} />
      )}

      {/* TAB: SERVICES */}
      {tab === "services" && (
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
              value={clientQuery}
              onChange={(e) => setClientQuery(e.target.value)}
              placeholder="Buscar cliente por nombre, teléfono o correo..."
              className="input-dark rounded-md px-4 py-2 text-sm w-full max-w-md"
            />
            <span className="text-xs text-[#a19d94]">{filteredClients.length} clientes</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredClients.map((client) => {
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

          <button type="submit" className="btn-gold px-5 py-2.5 rounded-md text-sm">
            Guardar configuración
          </button>
        </form>
      )}

      {/* TAB: POS / CAJA */}
      {tab === "pos" && (
        <PosPanel
          currency={tenant.currency}
          locale={tenant.locale}
          initialSummary={initialCashSummary}
          initialSales={initialSales}
          appointments={appointments}
          barbers={barbers}
          products={products}
          onDataChanged={refreshInventoryAndAppointments}
        />
      )}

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
      {tab === "inventory" && (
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
        />
      )}

      {/* TAB: REPORTS */}
      {tab === "reports" && (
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
          clients={clients}
          initialOverview={initialMembershipsOverview}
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
        />
      )}

      {/* TAB: BARBER PORTFOLIO */}
      {tab === "portfolio" && (
        <PortfolioPanel
          barbers={barbers}
          services={initialServices}
          initialItems={initialPortfolioItems}
        />
      )}

      {/* TAB: CFDI 4.0 & THERMAL RECEIPTS */}
      {tab === "receipts" && (
        <BillingReceiptsPanel
          currency={tenant.currency}
          locale={tenant.locale}
          sales={initialSales}
          initialFiscalProfile={initialFiscalProfile}
          initialReceipts={initialReceipts}
        />
      )}
    </div>
  );
}
