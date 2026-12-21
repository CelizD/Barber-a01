import { and, desc, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { barbers, payrollPayouts, posSales } from "@/db/schema";
import { recordAuditLog } from "@/lib/audit";

export type PayrollPeriod = "week" | "month" | "all";

export interface BarberPayrollRow {
  barberId: string;
  displayName: string;
  commissionRate: number;
  salesCount: number;
  serviceRevenueCents: number;
  productsRevenueCents: number;
  commissionCents: number;
  tipsCents: number;
  totalPayoutCents: number;
}

export function resolvePayrollWindow(period: PayrollPeriod): {
  periodStart: Date;
  periodEnd: Date;
} {
  const periodEnd = new Date();
  if (period === "week") {
    return {
      periodStart: new Date(periodEnd.getTime() - 7 * 24 * 60 * 60 * 1000),
      periodEnd,
    };
  }
  if (period === "month") {
    return {
      periodStart: new Date(periodEnd.getTime() - 30 * 24 * 60 * 60 * 1000),
      periodEnd,
    };
  }
  return {
    periodStart: new Date("2020-01-01T00:00:00.000Z"),
    periodEnd,
  };
}

export async function getPayrollReport(params: {
  tenantId: string;
  period?: PayrollPeriod;
  barberId?: string;
}): Promise<{
  period: PayrollPeriod;
  periodStart: string;
  periodEnd: string;
  rows: BarberPayrollRow[];
}> {
  const period = params.period ?? "month";
  const { periodStart, periodEnd } = resolvePayrollWindow(period);

  const tenantBarbers = await db
    .select()
    .from(barbers)
    .where(
      and(
        eq(barbers.tenantId, params.tenantId),
        params.barberId ? eq(barbers.id, params.barberId) : undefined,
      ),
    );

  const sales = await db
    .select()
    .from(posSales)
    .where(
      and(
        eq(posSales.tenantId, params.tenantId),
        params.barberId ? eq(posSales.barberId, params.barberId) : undefined,
        eq(posSales.paymentStatus, "PAID"),
        gte(posSales.createdAt, periodStart),
        lte(posSales.createdAt, periodEnd),
      ),
    );

  const rows: BarberPayrollRow[] = tenantBarbers.map((barber) => {
    const barberSales = sales.filter((s) => s.barberId === barber.id);
    const serviceRevenueCents = barberSales.reduce((acc, s) => acc + s.serviceSubtotalCents, 0);
    const productsRevenueCents = barberSales.reduce((acc, s) => acc + s.productsSubtotalCents, 0);
    const commissionCents = barberSales.reduce((acc, s) => acc + s.commissionCents, 0);
    const tipsCents = barberSales.reduce((acc, s) => acc + s.tipCents, 0);

    return {
      barberId: barber.id,
      displayName: barber.displayName,
      commissionRate: barber.commissionRate,
      salesCount: barberSales.length,
      serviceRevenueCents,
      productsRevenueCents,
      commissionCents,
      tipsCents,
      totalPayoutCents: commissionCents + tipsCents,
    };
  });

  rows.sort((a, b) => b.totalPayoutCents - a.totalPayoutCents);

  return {
    period,
    periodStart: periodStart.toISOString(),
    periodEnd: periodEnd.toISOString(),
    rows,
  };
}

export async function recordPayrollPayout(params: {
  tenantId: string;
  barberId: string;
  period: PayrollPeriod;
  actorUserId: string;
}) {
  const report = await getPayrollReport({
    tenantId: params.tenantId,
    period: params.period,
    barberId: params.barberId,
  });

  const row = report.rows[0];
  if (!row) {
    throw new Error("Barbero no encontrado para liquidación");
  }

  const [payout] = await db
    .insert(payrollPayouts)
    .values({
      tenantId: params.tenantId,
      barberId: row.barberId,
      periodStart: new Date(report.periodStart),
      periodEnd: new Date(report.periodEnd),
      servicesCount: row.salesCount,
      grossRevenueCents: row.serviceRevenueCents + row.productsRevenueCents,
      commissionCents: row.commissionCents,
      tipsCents: row.tipsCents,
      totalPayoutCents: row.totalPayoutCents,
      status: "PAID",
      createdByUserId: params.actorUserId,
    })
    .returning();

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "PAYROLL_PAYOUT_RECORDED",
    entityType: "payroll_payout",
    entityId: payout.id,
    metadata: {
      barberId: row.barberId,
      period: params.period,
      totalPayoutCents: payout.totalPayoutCents,
    },
  });

  return payout;
}

export async function listRecentPayouts(tenantId: string) {
  return db
    .select({
      id: payrollPayouts.id,
      barberName: barbers.displayName,
      servicesCount: payrollPayouts.servicesCount,
      commissionCents: payrollPayouts.commissionCents,
      tipsCents: payrollPayouts.tipsCents,
      totalPayoutCents: payrollPayouts.totalPayoutCents,
      status: payrollPayouts.status,
      paidAt: payrollPayouts.paidAt,
    })
    .from(payrollPayouts)
    .innerJoin(barbers, and(eq(payrollPayouts.barberId, barbers.id), eq(payrollPayouts.tenantId, barbers.tenantId)))
    .where(eq(payrollPayouts.tenantId, tenantId))
    .orderBy(desc(payrollPayouts.paidAt))
    .limit(30);
}
