export type PayrollPeriod = "week" | "month" | "all";

export function resolvePayrollWindow(period: PayrollPeriod, now = new Date()) {
  const periodEnd = now;
  const periodStart = period === "all" ? new Date("2020-01-01T00:00:00.000Z")
    : new Date(now.getTime() - (period === "week" ? 7 : 30) * 86400000);
  return { periodStart, periodEnd };
}

// Historical payouts were inclusive on both ends. The next payout excludes the
// previous endpoint and starts exactly there, avoiding gaps and double counting.
export function unsettledPayrollWindow(period: PayrollPeriod, cutoff: Date, lastEnd?: Date) {
  const { periodStart } = resolvePayrollWindow(period, cutoff);
  const start = lastEnd ?? periodStart;
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(cutoff.getTime()) || start >= cutoff)
    return null;
  return { periodStart: start, periodEnd: cutoff, exclusiveStart: !!lastEnd };
}

export function isWithinPayrollWindow(createdAt: Date, window: NonNullable<ReturnType<typeof unsettledPayrollWindow>>) {
  return (window.exclusiveStart ? createdAt > window.periodStart : createdAt >= window.periodStart)
    && createdAt <= window.periodEnd;
}
