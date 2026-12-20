import type { BillingCycle, VoucherType } from "@/db/schema";

export const DEFAULT_TRIAL_DAYS = 7;

export interface CycleQuote {
  cycle: BillingCycle;
  months: number;
  label: string;
  badge: string | null;
  baseMonthlyCents: number;
  regularTotalCents: number;
  billedTotalCents: number;
  effectiveMonthlyCents: number;
  savingsCents: number;
  savingsPercent: number;
}

/**
 * Exact SaaS Billing Cycle Pricing:
 * - MONTHLY (1 mes): 1 × mensual
 * - SEMIANNUAL (6 meses): 5 meses completos + 1 mes a mitad de precio = 5.5 × mensual
 * - ANNUAL (12 meses): 10 meses completos + 2 meses gratis = 10 × mensual
 */
export function calculateCycleQuote(
  monthlyPriceCents: number,
  cycle: BillingCycle,
): CycleQuote {
  if (cycle === "ANNUAL") {
    const months = 12;
    const regularTotalCents = monthlyPriceCents * months;
    const billedTotalCents = monthlyPriceCents * 10; // 2 meses gratis
    const savingsCents = regularTotalCents - billedTotalCents;
    return {
      cycle,
      months,
      label: "Anual (12 meses)",
      badge: "2 meses gratis",
      baseMonthlyCents: monthlyPriceCents,
      regularTotalCents,
      billedTotalCents,
      effectiveMonthlyCents: Math.round(billedTotalCents / months),
      savingsCents,
      savingsPercent: regularTotalCents > 0 ? Number(((savingsCents / regularTotalCents) * 100).toFixed(1)) : 0,
    };
  }

  if (cycle === "SEMIANNUAL") {
    const months = 6;
    const regularTotalCents = monthlyPriceCents * months;
    const billedTotalCents = Math.round(monthlyPriceCents * 5.5); // 5 meses + 1 mes a mitad de precio
    const savingsCents = regularTotalCents - billedTotalCents;
    return {
      cycle,
      months,
      label: "Semestral (6 meses)",
      badge: "1 mes a mitad de precio",
      baseMonthlyCents: monthlyPriceCents,
      regularTotalCents,
      billedTotalCents,
      effectiveMonthlyCents: Math.round(billedTotalCents / months),
      savingsCents,
      savingsPercent: regularTotalCents > 0 ? Number(((savingsCents / regularTotalCents) * 100).toFixed(1)) : 0,
    };
  }

  return {
    cycle: "MONTHLY",
    months: 1,
    label: "Mensual",
    badge: null,
    baseMonthlyCents: monthlyPriceCents,
    regularTotalCents: monthlyPriceCents,
    billedTotalCents: monthlyPriceCents,
    effectiveMonthlyCents: monthlyPriceCents,
    savingsCents: 0,
    savingsPercent: 0,
  };
}

export function applyVoucherToQuote(
  quote: CycleQuote,
  voucher: {
    type: VoucherType;
    freeMonths: number;
    discountPercent: number;
    fixedCreditCents: number;
  },
): {
  finalTotalCents: number;
  extraFreeDays: number;
  summary: string;
} {
  if (voucher.type === "FREE_MONTHS") {
    const months = Math.max(1, voucher.freeMonths);
    return {
      finalTotalCents: quote.billedTotalCents,
      extraFreeDays: months * 30,
      summary: `${months} ${months === 1 ? "mes gratis" : "meses gratis"} adicionales al periodo de prueba`,
    };
  }

  if (voucher.type === "PERCENT_DISCOUNT") {
    const pct = Math.min(100, Math.max(0, voucher.discountPercent));
    const discounted = Math.max(0, Math.round(quote.billedTotalCents * ((100 - pct) / 100)));
    return {
      finalTotalCents: discounted,
      extraFreeDays: 0,
      summary: `${pct}% de descuento en tu primer periodo`,
    };
  }

  const credit = Math.max(0, voucher.fixedCreditCents);
  const discounted = Math.max(0, quote.billedTotalCents - credit);
  return {
    finalTotalCents: discounted,
    extraFreeDays: 0,
    summary: `Crédito promocional aplicado en tu primer cobro`,
  };
}

export function computeTrialEndDate(
  fromDate: Date = new Date(),
  trialDays: number = DEFAULT_TRIAL_DAYS,
  extraFreeDays = 0,
): Date {
  return new Date(fromDate.getTime() + (trialDays + extraFreeDays) * 24 * 60 * 60 * 1000);
}
