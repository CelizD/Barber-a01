export type Cycle = "MONTHLY" | "SEMIANNUAL" | "ANNUAL";
export const cycleMonths = { MONTHLY: 1, SEMIANNUAL: 6, ANNUAL: 12 } as const;
export const GRACE_DAYS = 3;

// Calendar UTC months, clamped to the last day of the target month.
export function nextPeriod(start: Date, cycle: Cycle) {
  const date = new Date(start);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + cycleMonths[cycle]);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return date;
}

export function invoiceAmount(firstCycle: boolean, contracted: number, recurring: number) {
  const amount = firstCycle ? contracted : recurring;
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("INVALID_BILLING_AMOUNT");
  return amount;
}

export function graceExpired(due: Date, now: Date) {
  return now.getTime() >= due.getTime() + GRACE_DAYS * 86400000;
}
