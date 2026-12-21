// Monetary values are integer cents; never round an ambiguous typed value.
export const MAX_POS_CENTS = 2147483647;
export function parsePosAmount(value: string): number | null {
  const normalized = value.trim().replace(",", ".");
  if (!/^\d+(\.\d{0,2})?$/.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents >= 0 && cents <= MAX_POS_CENTS ? cents : null;
}
export function cashBalance(totalCents: number, receivedCents: number) {
  if (![totalCents, receivedCents].every(n => Number.isSafeInteger(n) && n >= 0 && n <= MAX_POS_CENTS)) {
    throw new Error("Importe de efectivo inválido");
  }
  return {
    changeCents: Math.max(0, receivedCents - totalCents),
    shortfallCents: Math.max(0, totalCents - receivedCents),
  };
}
export function formatPosCurrency(cents: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(cents / 100);
}
