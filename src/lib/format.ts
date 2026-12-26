export function formatCurrency(cents: number, currency = "MXN", locale = "es-MX"): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

export function normalizePhone(phone: string): string {
  const cleaned = phone.replace(/[^\d+]/g, "");
  return cleaned;
}

export function formatDateTime(iso: string | Date, locale = "es-MX"): string {
  const date = typeof iso === "string" ? new Date(iso) : iso;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export const DEFAULT_TIME_ZONE = "America/Mexico_City";

function zonedFormat(date: Date, options: Intl.DateTimeFormatOptions, timeZone?: string | null, locale?: string | null): string {
  try {
    return new Intl.DateTimeFormat(locale || "es-MX", { ...options, timeZone: timeZone || DEFAULT_TIME_ZONE }).format(date);
  } catch {
    // A misconfigured zone/locale must not prevent a customer notice.
    return new Intl.DateTimeFormat("es-MX", { ...options, timeZone: DEFAULT_TIME_ZONE }).format(date);
  }
}

/** Local wall-clock text for customer notices. Never depends on the server's time zone. */
export function formatAppointmentDateTime(date: Date, timeZone?: string | null, locale?: string | null): string {
  return zonedFormat(date, {
    weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
  }, timeZone, locale);
}

export function formatAppointmentTime(date: Date, timeZone?: string | null, locale?: string | null): string {
  return zonedFormat(date, { hour: "numeric", minute: "2-digit", hour12: true }, timeZone, locale);
}
