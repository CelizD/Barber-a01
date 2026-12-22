import { sessionScopeKey } from "@/lib/auth/jwt";
import { getCommercialEntitlements } from "@/modules/billing/commercial-access";
import { redirect } from "next/navigation";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { appointments, barbers, clients, services, tenants } from "@/db/schema";
import { getEmployeePermissions } from "@/lib/auth/tenant-permissions";
import { defaultTenantPermissions, type TenantPermission } from "@/lib/security/tenant-permissions";
import { getSession } from "@/lib/auth/session";
import { getCurrentShiftSummary, listRecentPosSales } from "@/modules/pos/service";
import { listInventory } from "@/modules/inventory/service";
import { listTenantBranches } from "@/modules/branches/service";
import { getMembershipsOverview } from "@/modules/memberships/service";
import { getTenantWalkInQueue, getWalkInReceptionQr } from "@/modules/walkin/service";
import { listTenantWaitlist } from "@/modules/waitlist/service";
import { listGiftCardOverview } from "@/modules/giftcards/service";
import { getTenantFiscalProfile, listTenantReceipts } from "@/modules/receipts/service";
import { DashboardShell } from "@/components/dashboard/DashboardShell";
import { OwnerDashboardClient } from "@/components/dashboard/OwnerDashboardClient";

export const dynamic = "force-dynamic";

export default async function ReceptionDashboardPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if ((session.role !== "RECEPTIONIST" && session.role !== "OWNER") || !session.tenantId) {
    redirect("/dashboard");
  }

  const permissions = session.role === "OWNER" ? defaultTenantPermissions("RECEPTIONIST") : await getEmployeePermissions(session);
  const can = (permission: TenantPermission) => permissions.includes(permission);

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, session.tenantId))
    .limit(1);

  if (!tenant) redirect("/login");

  const commercialEntitlements = await getCommercialEntitlements(tenant.id);
  const [
    apptRows,
    barberRows,
    clientRows,
    cashSummary,
    recentSales,
    inventoryData,
    branchData,
    serviceRows,
    membershipsOverview,
    walkInQueue,
    walkInQr,
    waitlistRows,
    giftCardsOverview,
    fiscalProfile,
    saleReceipts,
  ] = await Promise.all([
    can("agenda") ? db
      .select({
        id: appointments.id,
        startsAt: appointments.startsAt,
        status: appointments.status,
        priceCents: appointments.priceCents,
        depositCents: appointments.depositCents,
        depositStatus: appointments.depositStatus,
        tipCents: appointments.tipCents,
        reviewToken: appointments.reviewToken,
        barberName: barbers.displayName,
        clientName: sql<string>`coalesce(${appointments.bookingContactName}, ${clients.fullName})`,
        clientPhone: sql<string>`coalesce(${appointments.bookingContactPhone}, ${clients.phone})`,
        clientFrequent: clients.isFrequent,
        serviceId: services.id,
      serviceName: services.name,
      })
      .from(appointments)
      .innerJoin(barbers, and(eq(appointments.barberId, barbers.id), eq(appointments.tenantId, barbers.tenantId)))
      .innerJoin(clients, and(eq(appointments.clientId, clients.id), eq(appointments.tenantId, clients.tenantId)))
      .innerJoin(services, and(eq(appointments.serviceId, services.id), eq(appointments.tenantId, services.tenantId)))
      .where(eq(appointments.tenantId, tenant.id))
      .orderBy(desc(appointments.startsAt))
      .limit(50) : [],
    can("directory") ? db.select().from(barbers).where(eq(barbers.tenantId, tenant.id)) : [],
    can("clients") ? db
      .select()
      .from(clients)
      .where(eq(clients.tenantId, tenant.id))
      .orderBy(desc(clients.visitsCount)) : [],
    can("pos") ? getCurrentShiftSummary(tenant.id) : { openedAt: "", salesCount: 0, cashTotalCents: 0, cashAdjustmentCents: 0, onlineRefundCents: 0, depositCollectedCents: 0, cardTotalCents: 0, paymentLinkTotalCents: 0, tipsTotalCents: 0, grandTotalCents: 0 },
    can("pos") ? listRecentPosSales(tenant.id) : [],
    can("inventory") ? listInventory(tenant.id) : { products: [] },
    can("directory") ? listTenantBranches(tenant.id) : { branches: [], maxBranches: 0, planName: "" },
    can("directory") ? db.select().from(services).where(eq(services.tenantId, tenant.id)) : [],
    can("memberships") ? getMembershipsOverview(tenant.id) : { plans: [], memberships: [], activeMembersCount: 0, membershipMrrCents: 0 },
    can("walkin") ? getTenantWalkInQueue(tenant.id) : { entries: [], waitingCount: 0, estimatedNextWaitMinutes: 0 },
    can("walkin") ? getWalkInReceptionQr(tenant.slug) : { walkInUrl: "", qrDataUrl: "" },
    can("waitlist") ? listTenantWaitlist(tenant.id) : [],
    can("giftcards") ? listGiftCardOverview(tenant.id) : { plans: [], cards: [], recentRedemptions: [] },
    can("receipts") ? getTenantFiscalProfile(tenant.id) : null,
    can("receipts") ? listTenantReceipts(tenant.id) : [],
  ]);

  return (
    <DashboardShell
      expectedSessionScope={sessionScopeKey(session)}
      title={tenant.name}
      roleLabel="Recepción"
      userName={session.fullName}
      publicSlug={tenant.slug}
    >
      <OwnerDashboardClient
        cashierUserId={session.sub}
        roleMode="RECEPTIONIST"
        employeePermissions={permissions}
        commercialEntitlements={commercialEntitlements}
        tenant={tenant}
        initialAppointments={apptRows.map((a) => ({
          ...a,
          startsAt: a.startsAt.toISOString(),
        }))}
        initialBarbers={barberRows}
        initialServices={serviceRows}
        initialClients={clientRows}
        initialRankings={[]}
        initialReviews={[]}
        initialCashSummary={cashSummary}
        initialSales={recentSales.map((s) => ({
          ...s,
          createdAt: s.createdAt.toISOString(),
        }))}
        initialPayrollRows={[]}
        initialPayouts={[]}
        initialProducts={inventoryData.products}
        initialMarketingOverview={{
          program: null,
          rewards: [],
          balances: [],
          promos: [],
          campaigns: [],
          inactiveClientsCount: 0,
        }}
        initialBusinessReport={{
          period: "month",
          sales: {
            salesCount: 0,
            totalRevenueCents: 0,
            serviceRevenueCents: 0,
            productsRevenueCents: 0,
            tipsTotalCents: 0,
            byPaymentMethod: { CASH: 0, CARD: 0, PAYMENT_LINK: 0 },
            dailySeries: [],
          },
          noShows: {
            noShowCount: 0,
            completedCount: 0,
            noShowRatePercent: 0,
          },
          clientsMix: {
            newClientsCount: 0,
            returningClientsCount: 0,
            returningSharePercent: 0,
          },
          topServices: [],
          barberPerformance: [],
        }}
        initialBranchesData={branchData}
        initialMembershipsOverview={membershipsOverview}
        initialWalkInQueue={{ ...walkInQueue, ...walkInQr }}
        initialWaitlist={waitlistRows}
        initialGiftCardsOverview={giftCardsOverview}
        initialPortfolioItems={[]}
        initialFiscalProfile={fiscalProfile}
        initialReceipts={saleReceipts}
      />
    </DashboardShell>
  );
}
