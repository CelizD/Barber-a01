import { describe, expect, it } from "vitest";
import { nextPeriod, invoiceAmount, graceExpired } from "@/modules/billing/lifecycle-policy";
describe("F02.10 SaaS cycle policy", () => {
  it("uses calendar months, respecting leap years and year boundaries", () => {
    expect(nextPeriod(new Date("2028-01-31T14:00:00Z"), "MONTHLY").toISOString()).toBe(
      "2028-02-29T14:00:00.000Z",
    );
    expect(nextPeriod(new Date("2026-10-31T14:00:00Z"), "SEMIANNUAL").toISOString()).toBe(
      "2027-04-30T14:00:00.000Z",
    );
    expect(nextPeriod(new Date("2028-02-29T14:00:00Z"), "ANNUAL").toISOString()).toBe(
      "2029-02-28T14:00:00.000Z",
    );
  });
  it("keeps the first-cycle voucher discount, including zero, without making it recurring", () => {
    expect(invoiceAmount(true, 0, 49900)).toBe(0);
    expect(invoiceAmount(true, 25000, 49900)).toBe(25000);
    expect(invoiceAmount(false, 25000, 49900)).toBe(49900);
    expect(() => invoiceAmount(true, -1, 49900)).toThrow();
    expect(() => invoiceAmount(false, 0, 2.5)).toThrow();
  });
  it("does not suspend before three full days after expiry", () => {
    const due = new Date("2026-12-21T12:00:00Z");
    expect(graceExpired(due, new Date("2026-12-24T11:59:59Z"))).toBe(false);
    expect(graceExpired(due, new Date("2026-12-24T12:00:00Z"))).toBe(true);
  });
});
