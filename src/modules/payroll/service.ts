import { and, desc, eq, gt, gte, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, barbers, payrollPayouts, posSales, tenants } from "@/db/schema";
import { resolvePayrollWindow, unsettledPayrollWindow, isWithinPayrollWindow, type PayrollPeriod } from "./window";
export { resolvePayrollWindow, type PayrollPeriod } from "./window";

export class PayrollConflict extends Error {}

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
  payoutStart?: string;
  payoutEnd?: string;
}

export async function getPayrollReport(params: {
  tenantId: string;
  period?: PayrollPeriod;
  barberId?: string;
  pendingOnly?: boolean;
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

  const payouts = params.pendingOnly ? await db.select({
    barberId: payrollPayouts.barberId, periodEnd: payrollPayouts.periodEnd,
  }).from(payrollPayouts).where(and(eq(payrollPayouts.tenantId, params.tenantId),
    params.barberId ? eq(payrollPayouts.barberId, params.barberId) : undefined))
    .orderBy(desc(payrollPayouts.periodEnd)) : [];
  const lastEnds = new Map<string, Date>();
  for (const payout of payouts) if (!lastEnds.has(payout.barberId)) lastEnds.set(payout.barberId, payout.periodEnd);
  const earliest = new Date(Array.from(lastEnds.values()).reduce((min, date) => Math.min(min, date.getTime()), periodStart.getTime()));
  const sales = await db
    .select()
    .from(posSales)
    .where(
      and(
        eq(posSales.tenantId, params.tenantId),
        params.barberId ? eq(posSales.barberId, params.barberId) : undefined,
        eq(posSales.paymentStatus, "PAID"),
        gte(posSales.createdAt, earliest),
        lte(posSales.createdAt, periodEnd),
      ),
    );

  const rows: BarberPayrollRow[] = tenantBarbers.map((barber) => {
    const window = params.pendingOnly ? unsettledPayrollWindow(period, periodEnd, lastEnds.get(barber.id)) : null;
    const barberSales = sales.filter((s) => s.barberId === barber.id &&
      (!params.pendingOnly || (window && isWithinPayrollWindow(s.createdAt, window))));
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
      ...(window ? { payoutStart: window.periodStart.toISOString(), payoutEnd: window.periodEnd.toISOString() } : {}),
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
  expectedStart: string;
  expectedEnd: string;
  expectedAmountCents: number;
}) {
  const cutoff = new Date(params.expectedEnd);
  const age = Date.now() - cutoff.getTime();
  if (!Number.isFinite(age) || age < 0 || age > 15 * 60_000)
    throw new PayrollConflict("Actualiza el reporte antes de liquidar");

  return db.transaction(async (tx) => {
    // Same first lock as POS sales, closures and payment settlement.
    const [tenant] = await tx.select({ id: tenants.id }).from(tenants)
      .where(eq(tenants.id, params.tenantId)).limit(1).for("update");
    if (!tenant) throw new PayrollConflict("Barbería no disponible");
    await tx.execute(sql`SELECT pg_advisory_xact_lock(41033, hashtext(${params.tenantId + ":" + params.barberId}))`);
    const [barber] = await tx.select({ id: barbers.id }).from(barbers)
      .where(and(eq(barbers.tenantId, params.tenantId), eq(barbers.id, params.barberId))).limit(1);
    if (!barber) throw new PayrollConflict("Barbero no encontrado para liquidación");
    const [latest] = await tx.select({ periodEnd: payrollPayouts.periodEnd }).from(payrollPayouts)
      .where(and(eq(payrollPayouts.tenantId, params.tenantId), eq(payrollPayouts.barberId, params.barberId)))
      .orderBy(desc(payrollPayouts.periodEnd)).limit(1);
    const window = unsettledPayrollWindow(params.period, cutoff, latest?.periodEnd);
    if (!window || window.periodStart.toISOString() !== params.expectedStart)
      throw new PayrollConflict("El período cambió; actualiza el reporte");
    const periodSales = await tx.select().from(posSales).where(and(
      eq(posSales.tenantId, params.tenantId), eq(posSales.barberId, params.barberId),
      window.exclusiveStart ? gt(posSales.createdAt, window.periodStart) : gte(posSales.createdAt, window.periodStart),
      lte(posSales.createdAt, window.periodEnd),
    )).for("update");
    if (periodSales.some(sale => sale.paymentStatus === "PENDING_LINK"))
      throw new PayrollConflict("Hay cobros pendientes en el período; concílialos antes de liquidar");
    const sales = periodSales.filter(sale => sale.paymentStatus === "PAID");
    const commissionCents = sales.reduce((sum, sale) => sum + sale.commissionCents, 0);
    const tipsCents = sales.reduce((sum, sale) => sum + sale.tipCents, 0);
    const grossRevenueCents = sales.reduce((sum, sale) => sum + sale.serviceSubtotalCents + sale.productsSubtotalCents, 0);
    const totalPayoutCents = commissionCents + tipsCents;
    if (![commissionCents, tipsCents, grossRevenueCents, totalPayoutCents].every(
      n => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647) ||
      totalPayoutCents <= 0 || totalPayoutCents !== params.expectedAmountCents)
      throw new PayrollConflict("El importe cambió o no es válido; actualiza el reporte");
    const [payout] = await tx.insert(payrollPayouts).values({
      tenantId: params.tenantId, barberId: barber.id, periodStart: window.periodStart,
      periodEnd: window.periodEnd, servicesCount: sales.length, grossRevenueCents,
      commissionCents, tipsCents, totalPayoutCents, status: "PAID", createdByUserId: params.actorUserId,
    }).returning();
    await tx.insert(auditLogs).values({
      tenantId: params.tenantId, actorUserId: params.actorUserId, action: "PAYROLL_PAYOUT_RECORDED",
      entityType: "payroll_payout", entityId: payout.id,
      metadataJson: { barberId: barber.id, period: params.period, totalPayoutCents,
        periodStart: window.periodStart.toISOString(), periodEnd: window.periodEnd.toISOString() },
    });
    return payout;
  });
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
