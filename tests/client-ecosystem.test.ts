import { describe, expect, it } from "vitest";
import {
  computeDistanceKm,
  formatAppointmentFolio,
  generateBookingQrDataUrl,
  normalizeFolioPrefix,
  parseGoogleMapsCoords,
} from "@/lib/booking/folio";

describe("Client Ecosystem — Folio, QR & Geolocation Utilities", () => {
  it("formats and normalizes appointment folios deterministically", () => {
    const token = "4f9a2c1e-88ab-41de-9901-abcdef123456";
    const folio = formatAppointmentFolio(token);
    expect(folio).toBe("VB-4F9A2C1E");
    expect(normalizeFolioPrefix("vb-4f9a2c1e")).toBe("4f9a2c1e");
    expect(normalizeFolioPrefix("VB 4F9A-2C1E")).toBe("4f9a2c1e");
    expect(normalizeFolioPrefix("4f9a2c1e")).toBe("4f9a2c1e");
  });

  it("generates a PNG data URL QR code for a booking URL", async () => {
    const qr = await generateBookingQrDataUrl(
      "https://cita-barber.vorantheus.com/b/vorantheus-club/booking/4f9a2c1e",
    );
    expect(qr.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("computes Haversine distance in km and parses Google Maps URLs", () => {
    // Zócalo CDMX to Ángel de la Independencia (~3.4 km)
    const dist = computeDistanceKm(19.4326, -99.1332, 19.427, -99.1677);
    expect(dist).toBeGreaterThan(3.0);
    expect(dist).toBeLessThan(4.5);

    const parsedAt = parseGoogleMapsCoords(
      "https://www.google.com/maps/place/Barber/@19.432608,-99.133209,17z",
    );
    expect(parsedAt).toEqual({ latitude: 19.432608, longitude: -99.133209 });

    const parsedQuery = parseGoogleMapsCoords(
      "https://maps.google.com/?q=20.6597,-103.3496",
    );
    expect(parsedQuery).toEqual({ latitude: 20.6597, longitude: -103.3496 });
  });
});
