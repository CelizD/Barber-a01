import QRCode from "qrcode";

/**
 * Generates a short, human-readable appointment folio derived deterministically
 * from the appointment's manageToken (e.g. "VB-4F9A2C1E").
 */
export function formatAppointmentFolio(manageToken: string): string {
  const clean = manageToken.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase();
  return `VB-${clean}`;
}

/**
 * Normalizes a user-typed folio (e.g. "vb-4f9a2c1e", "4f9a 2c1e", "VB4F9A2C1E")
 * into its lowercase token prefix for lookup against appointments.manage_token.
 */
export function normalizeFolioPrefix(input: string): string {
  const stripped = input
    .trim()
    .toUpperCase()
    .replace(/^VB[-\s]?/, "")
    .replace(/[^A-Z0-9]/g, "");
  return stripped.toLowerCase();
}

export async function generateBookingQrDataUrl(url: string): Promise<string> {
  return QRCode.toDataURL(url, {
    width: 240,
    margin: 1,
    color: { dark: "#111111", light: "#ffffff" },
  });
}

export function buildPublicBookingUrl(slug: string, manageToken: string): string {
  const bookingHost = process.env.BOOKING_APP_HOST?.trim()
    ?.replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  if (bookingHost) {
    return `https://${bookingHost}/b/${slug}/booking/${manageToken}`;
  }
  const appHost = (process.env.APP_URL || "https://barber.vorantheus.com")
    .trim()
    .replace(/\/+$/, "");
  const base = appHost.startsWith("http") ? appHost : `https://${appHost}`;
  return `${base}/b/${slug}/booking/${manageToken}`;
}

/**
 * Haversine distance in kilometers between two WGS84 coordinates.
 */
export function computeDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((R * c).toFixed(2));
}

/**
 * Extracts latitude/longitude from common Google Maps URLs
 * (e.g. ".../@19.4326,-99.1332,17z" or "...?q=19.4326,-99.1332").
 */
export function parseGoogleMapsCoords(
  url: string,
): { latitude: number; longitude: number } | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  const patterns = [
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /[?&](?:q|ll|query)=(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
  ];
  for (const rx of patterns) {
    const m = trimmed.match(rx);
    if (m) {
      const latitude = Number(m[1]);
      const longitude = Number(m[2]);
      if (
        Number.isFinite(latitude) &&
        Number.isFinite(longitude) &&
        latitude >= -90 &&
        latitude <= 90 &&
        longitude >= -180 &&
        longitude <= 180
      ) {
        return { latitude, longitude };
      }
    }
  }
  return null;
}
