import type { AppointmentStatus, GiftCardStatus, GiftCardType } from "@/db/schema";

export class GiftCardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GiftCardError";
  }
}

const money = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647;

/** Service identity is required even for unrestricted packages, never inferred from price. */
export function prepaidDiscount(input: {
  packageServiceId: string | null;
  serviceId?: string | null;
  remainingCredits: number;
  targetAmountCents: number;
  serviceAmountCents?: number;
}) {
  if (!money(input.remainingCredits) || input.remainingCredits <= 0) throw new GiftCardError("Este paquete prepagado ya no tiene usos disponibles");
  if (!input.serviceId) throw new GiftCardError("Selecciona un servicio del catálogo para canjear el paquete");
  if (input.packageServiceId && input.packageServiceId !== input.serviceId) {
    throw new GiftCardError("Este paquete prepagado aplica solo a un servicio específico");
  }
  const amount = input.serviceAmountCents ?? input.targetAmountCents;
  if (!money(input.targetAmountCents) || !money(amount) || amount <= 0 || amount > input.targetAmountCents) {
    throw new GiftCardError("El paquete solo cubre un servicio de importe positivo");
  }
  return { discountCents: amount, creditsToUse: 1 };
}

/** No cancellation initiated at/after the appointment start returns a booking voucher.
 * No-show, completed or in-progress appointments never qualify for automatic restoration. */
export function canRestoreBookingVoucher(status: AppointmentStatus, startsAt: Date, at: Date) {
  return (status === "PENDING" || status === "CONFIRMED") &&
    Number.isFinite(startsAt.getTime()) && Number.isFinite(at.getTime()) &&
    at.getTime() < startsAt.getTime();
}

/** Refuse inconsistent balances, rather than mark a redemption reversed after clipping value. */
export function restoredVoucherValues(card: {
  type: GiftCardType;
  initialBalanceCents: number;
  remainingBalanceCents: number;
  totalCredits: number;
  remainingCredits: number;
  status: GiftCardStatus;
  expiresAt: Date | null;
}, redemption: { amountCents: number; creditsUsed: number }, at: Date) {
  if (![card.initialBalanceCents, card.remainingBalanceCents, card.totalCredits, card.remainingCredits,
    redemption.amountCents, redemption.creditsUsed].every(money) ||
    card.remainingBalanceCents > card.initialBalanceCents || card.remainingCredits > card.totalCredits ||
    redemption.amountCents <= 0 ||
    (card.type === "GIFT_CARD" ? redemption.creditsUsed !== 0 : redemption.creditsUsed !== 1)) {
    throw new GiftCardError("Canje histórico inconsistente; requiere conciliación");
  }
  const balance = card.remainingBalanceCents + (card.type === "GIFT_CARD" ? redemption.amountCents : 0);
  const credits = card.remainingCredits + (card.type === "PREPAID_PACKAGE" ? redemption.creditsUsed : 0);
  if (balance > card.initialBalanceCents || credits > card.totalCredits) {
    throw new GiftCardError("La devolución excede el saldo original; requiere conciliación");
  }
  const status: GiftCardStatus = card.status === "CANCELLED" ? "CANCELLED"
    : card.status === "EXPIRED" || (card.expiresAt && card.expiresAt.getTime() <= at.getTime()) ? "EXPIRED"
      : (card.type === "GIFT_CARD" ? balance > 0 : credits > 0) ? "ACTIVE" : "DEPLETED";
  return { remainingBalanceCents: balance, remainingCredits: credits, status };
}

/** A zero-gross checkout is a service completion, not a monetary capture.
 * Require existing, unreversed booking tender and a paid-zero appointment. */
export function permitsPrepaidZeroCheckout(input: {
  hasVerifiedBookingRedemption: boolean;
  status: AppointmentStatus;
  appointmentPriceCents: number;
  depositCents: number;
  depositStatus: string;
  voucherCode?: string | null;
  loyaltyToken?: string | null;
  cashReceivedCents?: number | null;
  paymentMethod: string;
}) {
  return input.hasVerifiedBookingRedemption &&
    ["CONFIRMED", "IN_PROGRESS", "COMPLETED"].includes(input.status) &&
    input.appointmentPriceCents === 0 && input.depositCents === 0 && input.depositStatus === "PAID" &&
    !input.voucherCode?.trim() && !input.loyaltyToken &&
    (input.cashReceivedCents == null || input.cashReceivedCents === 0) &&
    (input.paymentMethod === "CASH" || input.paymentMethod === "CARD");
}
