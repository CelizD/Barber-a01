import { describe, expect, it } from "vitest";
import {
  applyVoucherToQuote,
  calculateCycleQuote,
  computeTrialEndDate,
  DEFAULT_TRIAL_DAYS,
} from "@/modules/billing/pricing";
import { formatCurrency } from "@/lib/format";
import { validateStrongPassword } from "@/lib/security/password-policy";
import { hasStaffPermission } from "@/lib/security/staff-rbac";

describe("SaaS Billing Cycles (7-day trial, Monthly, Semiannual 50% off 1 month, Annual 2 months free)", () => {
  const MONTHLY = 100000; // $1,000.00 MXN

  it("calculates MONTHLY, SEMIANNUAL (5.5 months), and ANNUAL (10 months) accurately", () => {
    const m = calculateCycleQuote(MONTHLY, "MONTHLY");
    expect(m.months).toBe(1);
    expect(m.billedTotalCents).toBe(100000);
    expect(m.savingsCents).toBe(0);

    const s = calculateCycleQuote(MONTHLY, "SEMIANNUAL");
    expect(s.months).toBe(6);
    expect(s.regularTotalCents).toBe(600000);
    expect(s.billedTotalCents).toBe(550000); // 5 full months + 1 month at 50%
    expect(s.savingsCents).toBe(50000);

    const a = calculateCycleQuote(MONTHLY, "ANNUAL");
    expect(a.months).toBe(12);
    expect(a.regularTotalCents).toBe(1200000);
    expect(a.billedTotalCents).toBe(1000000); // 2 months free
    expect(a.savingsCents).toBe(200000);
  });

  it("preserves fractional peso amounts in the commercial cycle display", () => {
    const semiannual = calculateCycleQuote(49900, "SEMIANNUAL");
    expect(semiannual.billedTotalCents).toBe(274450);
    expect(formatCurrency(semiannual.billedTotalCents, "MXN", "es-MX")).toContain("2,744.5");
  });

  it("applies FREE_MONTHS and PERCENT_DISCOUNT vouchers and computes 7-day trial + free months", () => {
    const annual = calculateCycleQuote(MONTHLY, "ANNUAL");
    const freeMonth = applyVoucherToQuote(annual, {
      type: "FREE_MONTHS",
      freeMonths: 2,
      discountPercent: 0,
      fixedCreditCents: 0,
    });
    expect(freeMonth.extraFreeDays).toBe(60);

    const base = new Date("2026-12-20T00:00:00Z");
    const trialEnd = computeTrialEndDate(base, DEFAULT_TRIAL_DAYS, freeMonth.extraFreeDays);
    expect(trialEnd.getTime() - base.getTime()).toBe(67 * 24 * 60 * 60 * 1000);

    const halfOff = applyVoucherToQuote(annual, {
      type: "PERCENT_DISCOUNT",
      freeMonths: 0,
      discountPercent: 50,
      fixedCreditCents: 0,
    });
    expect(halfOff.finalTotalCents).toBe(500000);
  });

  it("enforces strong password policy and rejects demo passwords", () => {
    expect(validateStrongPassword("Admin123!").valid).toBe(false);
    expect(validateStrongPassword("short1!A").valid).toBe(false);
    expect(validateStrongPassword("Vorantheus#2026Pro").valid).toBe(true);
  });

  it("enforces granular Staff RBAC permissions across roles", () => {
    expect(hasStaffPermission("SUPER_ADMIN", "maintenance:write")).toBe(true);
    expect(hasStaffPermission("SUPPORT", "billing:write")).toBe(false);
    expect(hasStaffPermission("SUPPORT", "tenants:impersonate")).toBe(true);
    expect(hasStaffPermission("SALES", "vouchers:write")).toBe(true);
    expect(hasStaffPermission("SALES", "feature_flags:write")).toBe(false);
    expect(hasStaffPermission("AUDITOR", "audit:read")).toBe(true);
    expect(hasStaffPermission("AUDITOR", "tenants:write")).toBe(false);
  });
});
