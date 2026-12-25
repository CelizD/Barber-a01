import { describe, expect, it } from "vitest";
import { canRestoreBookingVoucher, permitsPrepaidZeroCheckout, prepaidDiscount, restoredVoucherValues } from "@/modules/giftcards/policy";

const at = new Date("2026-12-24T12:00:00Z");
const future = new Date("2026-12-24T12:00:01Z");
const pkg = { packageServiceId: "cut", serviceId: "cut", remainingCredits: 1, targetAmountCents: 12000, serviceAmountCents: 8000 };
const card = { type: "PREPAID_PACKAGE" as const, status: "DEPLETED" as const, initialBalanceCents: 0,
  remainingBalanceCents: 0, totalCredits: 1, remainingCredits: 0, expiresAt: null };
const redemption = { amountCents: 8000, creditsUsed: 1 };
const zero = { hasVerifiedBookingRedemption: true, status: "CONFIRMED" as const, appointmentPriceCents: 0,
  depositCents: 0, depositStatus: "PAID", paymentMethod: "CARD" };

describe("HOTFIX-01 voucher policy", () => {
  it("covers one selected service only", () => expect(prepaidDiscount(pkg)).toEqual({ discountCents: 8000, creditsToUse: 1 }));
  it("allows unrestricted packages only with service identity", () => {
    expect(prepaidDiscount({ ...pkg, packageServiceId: null }).creditsToUse).toBe(1);
    expect(() => prepaidDiscount({ ...pkg, packageServiceId: null, serviceId: null })).toThrow();
  });
  it.each([null, undefined, "", "other"])("rejects wrong service: %s", serviceId =>
    expect(() => prepaidDiscount({ ...pkg, serviceId })).toThrow());
  it.each([0, -1, 1.5, NaN, Infinity, 12001, 2147483648])("rejects invalid service cents: %s", serviceAmountCents =>
    expect(() => prepaidDiscount({ ...pkg, serviceAmountCents })).toThrow());
  it("rejects exhausted package", () => expect(() => prepaidDiscount({ ...pkg, remainingCredits: 0 })).toThrow());
  it.each(["PENDING", "CONFIRMED"] as const)("restores timely %s", status => expect(canRestoreBookingVoucher(status, future, at)).toBe(true));
  it.each(["CANCELLED", "NO_SHOW", "IN_PROGRESS", "COMPLETED"] as const)("never restores %s", status =>
    expect(canRestoreBookingVoucher(status, future, at)).toBe(false));
  it("rejects exact start, past and invalid time", () => {
    expect(canRestoreBookingVoucher("CONFIRMED", at, at)).toBe(false);
    expect(canRestoreBookingVoucher("CONFIRMED", at, future)).toBe(false);
    expect(canRestoreBookingVoucher("PENDING", new Date(NaN), at)).toBe(false);
  });
  it("restores exact credits", () => expect(restoredVoucherValues(card, redemption, at)).toEqual({
    remainingBalanceCents: 0, remainingCredits: 1, status: "ACTIVE" }));
  it.each(["CANCELLED", "EXPIRED"] as const)("preserves terminal %s", status =>
    expect(restoredVoucherValues({ ...card, status }, redemption, at).status).toBe(status));
  it("cannot revive a time-expired card", () =>
    expect(restoredVoucherValues({ ...card, expiresAt: at }, redemption, at).status).toBe("EXPIRED"));
  it("rejects duplicate restoration and corrupted amounts", () => {
    expect(() => restoredVoucherValues({ ...card, remainingCredits: 1 }, redemption, at)).toThrow();
    expect(() => restoredVoucherValues(card, { ...redemption, creditsUsed: 2 }, at)).toThrow();
    expect(() => restoredVoucherValues(card, { ...redemption, amountCents: 0 }, at)).toThrow();
  });
  it("restores cash card exact cents, not credits", () => {
    const cash = { ...card, type: "GIFT_CARD" as const, initialBalanceCents: 10000, remainingBalanceCents: 2000, totalCredits: 0 };
    expect(restoredVoucherValues(cash, { amountCents: 8000, creditsUsed: 0 }, at).remainingBalanceCents).toBe(10000);
    expect(() => restoredVoucherValues(cash, { amountCents: 8001, creditsUsed: 0 }, at)).toThrow();
  });
  it.each(["CARD", "CASH"])("accepts verified zero completion with %s", paymentMethod =>
    expect(permitsPrepaidZeroCheckout({ ...zero, paymentMethod })).toBe(true));
  it.each([
    { hasVerifiedBookingRedemption: false }, { appointmentPriceCents: 1 }, { depositCents: 1 },
    { depositStatus: "PENDING" }, { voucherCode: "PKG" }, { loyaltyToken: "token" },
    { cashReceivedCents: 100 }, { paymentMethod: "PAYMENT_LINK" }, { status: "CANCELLED" as const },
    { status: "NO_SHOW" as const }, { status: "PENDING" as const },
  ])("rejects unsafe zero completion: %j", overrides =>
    expect(permitsPrepaidZeroCheckout({ ...zero, ...overrides })).toBe(false));
});
