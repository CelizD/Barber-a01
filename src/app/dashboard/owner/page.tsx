import { sessionScopeKey } from "@/lib/auth/jwt";
import { getCommercialEntitlements, getCommercialUsage } from "@/modules/billing/commercial-access";
import { ClientHistoryReviewPanel } from "@/components/dashboard/ClientHistoryReviewPanel";
import { redirect } from "next/navigation";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { appointments, barbers, clients, services, tenants } from "@/db/schema";
import { getSession } from "@/lib/auth/session";
import { getBarberRankings, listTenantReviews } from "@/modules/reviews/service";
import { getCurrentShiftSummary, listRecentPosSales } from "@/modules/pos/service";
import { getPayrollReport, listRecentPayouts } from "@/modules/payroll/service";
import { listInventory } from "@/modules/inventory/service";
import { getMarketingOverview } from "@/modules/marketing/service";
import { getBusinessReports } from "@/modules/analytics/service";
import { listTenantBranches } from "@/modules/branches/service";
import { getMembershipsOverview } from "@/modules/memberships/service";
import { getTenantWalkInQueue, getWalkInReceptionQr } from "@/modules/walkin/service";
import { listTenantWaitlist } from "@/modules/waitlist/service";
import { listGiftCardOverview } from "@/modules/giftcards/service";
import { listTenantPortfolio } from "@/modules/portfolio/service";
import { getTenantFiscalProfile, listTenantReceipts } from "@/modules/receipts/service";
import { DashboardShell } from "@/components/dashboard/DashboardShell";
import { OwnerDashboardClient } from "@/components/dashboard/OwnerDashboardClient";

export const dynamic = "force-dynamic";

export default async function OwnerDashboardPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "OWNER" || !session.tenantId) redirect("/dashboard");

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, session.tenantId))
    .limit(1);

  if (!tenant) redirect("/login");

  const [commercialEntitlements, commercialUsage] = await Promise.all([getCommercialEntitlements(tenant.id), getCommercialUsage(tenant.id)]);
  const [
    apptRows,
    barberRows,
    frequentClients,
    rankings,
    reviewRows,
    cashSummary,
    recentSales,
    payrollReport,
    recentPayouts,
    inventoryData,
    marketingOverview,
    businessReport,
    branchData,
    serviceRows,
    membershipsOverview,
    walkInQueue,
    walkInQr,
    waitlistRows,
    giftCardsOverview,
    portfolioItems,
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
      .limit(50),
    db.select().from(barbers).where(eq(barbers.tenantId, tenant.id)),
    db.select({ total: sql<number>`count(*)::int` }).from(clients)
      .where(and(eq(clients.tenantId, tenant.id), eq(clients.isFrequent, true))),
    getBarberRankings({ tenantId: tenant.id, period: "all", sortBy: "rating" }),
    listTenantReviews(tenant.id),
    getCurrentShiftSummary(tenant.id),
    listRecentPosSales(tenant.id),
    getPayrollReport({ tenantId: tenant.id, period: "month" }),
    listRecentPayouts(tenant.id),
    listInventory(tenant.id),
    getMarketingOverview(tenant.id),
    commercialEntitlements.business_reports ? getBusinessReports({ tenantId: tenant.id, period: "month" }) : null,
    listTenantBranches(tenant.id),
    db.select().from(services).where(eq(services.tenantId, tenant.id)),
    getMembershipsOverview(tenant.id),
    getTenantWalkInQueue(tenant.id),
    getWalkInReceptionQr(tenant.slug),
    listTenantWaitlist(tenant.id),
    listGiftCardOverview(tenant.id),
    listTenantPortfolio({ tenantId: tenant.id }),
    getTenantFiscalProfile(tenant.id),
    listTenantReceipts(tenant.id),
  ]);

  return (
    <DashboardShell
      expectedSessionScope={sessionScopeKey(session)}
      title={tenant.name}
      roleLabel="Dueño de Barbería"
      userName={session.fullName}
      publicSlug={tenant.slug}
      impersonatedByAdminEmail={session.impersonatedByAdminEmail}
    >
      {!session.impersonatedByAdminId && <ClientHistoryReviewPanel />}
      <OwnerDashboardClient
        cashierUserId={session.sub}
        commercialEntitlements={commercialEntitlements}
        commercialUsage={commercialUsage}
        allowPaymentOperations={!session.impersonatedByAdminId}
        tenant={tenant}
        initialAppointments={apptRows.map((a) => ({
          ...a,
          startsAt: a.startsAt.toISOString(),
        }))}
        initialBarbers={barberRows}
        initialServices={serviceRows}
        initialFrequentClients={frequentClients[0]?.total ?? 0}
        initialRankings={rankings}
        initialReviews={reviewRows.map((r) => ({
          ...r,
          createdAt: r.createdAt.toISOString(),
        }))}
        initialCashSummary={cashSummary}
        initialSales={recentSales.map((s) => ({
          ...s,
          createdAt: s.createdAt.toISOString(),
        }))}
        initialPayrollRows={payrollReport.rows}
        initialPayouts={recentPayouts.map((p) => ({
          ...p,
          paidAt: p.paidAt.toISOString(),
        }))}
        initialProducts={inventoryData.products}
        initialMarketingOverview={marketingOverview}
        initialBusinessReport={businessReport}
        initialBranchesData={branchData}
        initialMembershipsOverview={membershipsOverview}
        initialWalkInQueue={{ ...walkInQueue, ...walkInQr }}
        initialWaitlist={waitlistRows}
        initialGiftCardsOverview={giftCardsOverview}
        initialPortfolioItems={portfolioItems}
        initialFiscalProfile={fiscalProfile}
        initialReceipts={saleReceipts}
      />
    </DashboardShell>
  );
}
