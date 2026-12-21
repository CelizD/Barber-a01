import { redirect } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { appointments, barbers, clients, services, tenants } from "@/db/schema";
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

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, session.tenantId))
    .limit(1);

  if (!tenant) redirect("/login");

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
    db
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
        clientName: clients.fullName,
        clientPhone: clients.phone,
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
      .limit(50),
    db.select().from(barbers).where(eq(barbers.tenantId, tenant.id)),
    db
      .select()
      .from(clients)
      .where(eq(clients.tenantId, tenant.id))
      .orderBy(desc(clients.visitsCount)),
    getCurrentShiftSummary(tenant.id),
    listRecentPosSales(tenant.id),
    listInventory(tenant.id),
    listTenantBranches(tenant.id),
    db.select().from(services).where(eq(services.tenantId, tenant.id)),
    getMembershipsOverview(tenant.id),
    getTenantWalkInQueue(tenant.id),
    getWalkInReceptionQr(tenant.slug),
    listTenantWaitlist(tenant.id),
    listGiftCardOverview(tenant.id),
    getTenantFiscalProfile(tenant.id),
    listTenantReceipts(tenant.id),
  ]);

  return (
    <DashboardShell
      title={tenant.name}
      roleLabel="Recepción"
      userName={session.fullName}
      publicSlug={tenant.slug}
    >
      <OwnerDashboardClient
        cashierUserId={session.sub}
        roleMode="RECEPTIONIST"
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
