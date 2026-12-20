import { describe, expect, it } from "vitest";
import { computeAvailableSlots } from "@/modules/booking/availability";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { generateCurrentTotpCode, verifyTotpCode } from "@/lib/auth/totp";
import { signSessionToken, verifySessionToken } from "@/lib/auth/jwt";

describe("Availability Engine", () => {
  it("excludes overlapping appointments and time blocks while respecting service duration", () => {
    const fixedNow = new Date("2027-06-14T08:00:00.000Z");
    const slots = computeAvailableSlots({
      dateYmd: "2027-06-15",
      scheduleStart: "09:00",
      scheduleEnd: "12:00",
      durationMinutes: 60,
      stepMinutes: 30,
      now: fixedNow,
      busyIntervals: [
        {
          startsAt: new Date("2027-06-15T10:00:00.000Z"),
          endsAt: new Date("2027-06-15T11:00:00.000Z"),
        },
      ],
    });

    const labels = slots.map((s) => s.label);
    expect(labels).toEqual(["09:00", "11:00"]);
  });
});

describe("Security: Password, JWT, and Admin 2FA TOTP", () => {
  it("hashes and verifies passwords with scrypt", () => {
    const hash = hashPassword("Vorantheus2026!");
    expect(verifyPassword("Vorantheus2026!", hash)).toBe(true);
    expect(verifyPassword("wrong-pass", hash)).toBe(false);
  });

  it("validates Super Admin TOTP codes and rejects invalid codes", () => {
    const secret = "JBSWY3DPEHPK3PXP";
    const email = "admin@vorantheus.com";
    const validCode = generateCurrentTotpCode(secret, email);

    expect(verifyTotpCode(secret, email, validCode)).toBe(true);
    expect(verifyTotpCode(secret, email, "000000")).toBe(false);
  });

  it("signs and verifies JWT session payloads", async () => {
    const token = await signSessionToken({
      sub: "user-123",
      email: "owner@vorantheus.com",
      fullName: "Owner Demo",
      role: "OWNER",
      tenantId: "tenant-123",
      twoFactorVerified: true,
    });

    const decoded = await verifySessionToken(token);
    expect(decoded).not.toBeNull();
    expect(decoded?.role).toBe("OWNER");
    expect(decoded?.tenantId).toBe("tenant-123");
  });
});
