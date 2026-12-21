import { assertCommercialFeature } from "@/modules/billing/commercial-access";
import { and, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { appointments, clients, posSales, services } from "@/db/schema";
import { getBarberRankings, type BarberRankingRow } from "@/modules/reviews/service";

export type ReportPeriod = "day" | "week" | "month";

export interface TopServiceRow {
  serviceId: string;
  serviceName: string;
  bookingsCount: number;
  revenueCents: number;
}

export interface DailyRevenuePoint {
  date: string;
  totalCents: number;
  salesCount: number;
}

export interface BusinessReport {
  period: ReportPeriod;
  sales: {
    salesCount: number;
    totalRevenueCents: number;
    serviceRevenueCents: number;
    productsRevenueCents: number;
    tipsTotalCents: number;
    byPaymentMethod: {
      CASH: number;
      CARD: number;
      PAYMENT_LINK: number;
    };
    dailySeries: DailyRevenuePoint[];
  };
  noShows: {
    noShowCount: number;
    completedCount: number;
    noShowRatePercent: number;
  };
  clientsMix: {
    newClientsCount: number;
    returningClientsCount: number;
    returningSharePercent: number;
  };
  topServices: TopServiceRow[];
  barberPerformance: BarberRankingRow[];
}

export function computeRatePercent(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Number(((numerator / denominator) * 100).toFixed(1));
}

function getPeriodCutoff(period: ReportPeriod): Date {
  const now = new Date();
  if (period === "day") {
    const start = new Date(now);
    start.setUTCHours(0, 0, 0, 0);
    return start;
  }
  const days = period === "week" ? 7 : 30;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

export async function getBusinessReports(params: {
  tenantId: string;
  period?: ReportPeriod;
}): Promise<BusinessReport> {
  await assertCommercialFeature(params.tenantId, "business_reports");
  const period = params.period ?? "month";
  const since = getPeriodCutoff(period);

  const [salesRows, apptRows, tenantClients, barberPerformance] = await Promise.all([
    db
      .select()
      .from(posSales)
      .where(
        and(
          eq(posSales.tenantId, params.tenantId),
          eq(posSales.paymentStatus, "PAID"),
          gte(posSales.createdAt, since),
        ),
      ),
    db
      .select({
        id: appointments.id,
        status: appointments.status,
        priceCents: appointments.priceCents,
        serviceId: appointments.serviceId,
        serviceName: services.name,
        clientId: appointments.clientId,
      })
      .from(appointments)
      .innerJoin(services, and(eq(appointments.serviceId, services.id), eq(appointments.tenantId, services.tenantId)))
      .where(and(eq(appointments.tenantId, params.tenantId), gte(appointments.startsAt, since))),
    db.select().from(clients).where(eq(clients.tenantId, params.tenantId)),
    getBarberRankings({
      tenantId: params.tenantId,
      period: period === "day" ? "week" : period,
      sortBy: "revenue",
    }),
  ]);

  // 1. Sales breakdown & daily series
  let totalRevenueCents = 0;
  let serviceRevenueCents = 0;
  let productsRevenueCents = 0;
  let tipsTotalCents = 0;
  const byPaymentMethod = { CASH: 0, CARD: 0, PAYMENT_LINK: 0 };
  const byDay = new Map<string, { totalCents: number; salesCount: number }>();

  for (const s of salesRows) {
    totalRevenueCents += s.totalCents;
    serviceRevenueCents += s.serviceSubtotalCents - s.loyaltyDiscountCents;
    productsRevenueCents += s.productsSubtotalCents;
    tipsTotalCents += s.tipCents;
    byPaymentMethod[s.paymentMethod] += s.totalCents;

    const dayKey = s.createdAt.toISOString().slice(0, 10);
    const current = byDay.get(dayKey) ?? { totalCents: 0, salesCount: 0 };
    current.totalCents += s.totalCents;
    current.salesCount += 1;
    byDay.set(dayKey, current);
  }

  const dailySeries: DailyRevenuePoint[] = Array.from(byDay.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, val]) => ({ date, ...val }));

  // 2. No-show rate
  const completedCount = apptRows.filter((a) => a.status === "COMPLETED").length;
  const noShowCount = apptRows.filter((a) => a.status === "NO_SHOW").length;
  const noShowRatePercent = computeRatePercent(noShowCount, completedCount + noShowCount);

  // 3. Top services
  const serviceMap = new Map<string, TopServiceRow>();
  for (const a of apptRows) {
    if (a.status === "CANCELLED") continue;
    const existing = serviceMap.get(a.serviceId) ?? {
      serviceId: a.serviceId,
      serviceName: a.serviceName,
      bookingsCount: 0,
      revenueCents: 0,
    };
    existing.bookingsCount += 1;
    existing.revenueCents += a.priceCents;
    serviceMap.set(a.serviceId, existing);
  }
  const topServices = Array.from(serviceMap.values()).sort(
    (a, b) => b.bookingsCount - a.bookingsCount || b.revenueCents - a.revenueCents,
  );

  // 4. New vs Returning clients
  const returningClientsCount = tenantClients.filter((c) => c.visitsCount >= 2).length;
  const newClientsCount = tenantClients.filter((c) => c.visitsCount <= 1).length;
  const returningSharePercent = computeRatePercent(
    returningClientsCount,
    newClientsCount + returningClientsCount,
  );

  return {
    period,
    sales: {
      salesCount: salesRows.length,
      totalRevenueCents,
      serviceRevenueCents,
      productsRevenueCents,
      tipsTotalCents,
      byPaymentMethod,
      dailySeries,
    },
    noShows: {
      noShowCount,
      completedCount,
      noShowRatePercent,
    },
    clientsMix: {
      newClientsCount,
      returningClientsCount,
      returningSharePercent,
    },
    topServices,
    barberPerformance,
  };
}
