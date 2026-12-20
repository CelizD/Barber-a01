import { createHmac } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  authLoginAttempts,
  barbers,
  paymentWebhookEvents,
  revokedSessions,
  services,
  tenants,
} from "@/db/schema";
import { resolveDbSslConfig } from "@/db";
import { getJwtSecretString, signSessionToken, verifySessionToken } from "@/lib/auth/jwt";
import { deriveEncryptionKey } from "@/lib/security/crypto";
import { assertTenantScope, isSessionRevoked, revokeSessionToken } from "@/lib/auth/session";
import {
  checkLoginRateLimit,
  clearLoginFailures,
  recordLoginFailure,
} from "@/lib/auth/rate-limit";
import { verifyCronAuthorization } from "@/lib/security/cron";
import { POST as webhookPost } from "@/app/api/webhooks/payments/route";
import { utcToZonedParts, zonedDateTimeToUtc } from "@/modules/booking/availability";
import {
  BookingValidationError,
  createPublicBooking,
  expirePendingDeposits,
} from "@/modules/booking/service";

const testRateKey = `127.0.0.1:p0-rate-${Date.now()}@vorantheus.com`;
const createdEventIds: string[] = [];
const createdAppointmentIds: string[] = [];
const createdJtis: string[] = [];

describe("P0 Launch Blockers Security Hardening", () => {
  afterAll(async () => {
    await db.delete(authLoginAttempts).where(eq(authLoginAttempts.identifier, testRateKey));
    for (const jti of createdJtis) {
      await db.delete(revokedSessions).where(eq(revokedSessions.jti, jti));
    }
    for (const evtId of createdEventIds) {
      await db.delete(paymentWebhookEvents).where(eq(paymentWebhookEvents.eventId, evtId));
    }
    for (const apptId of createdAppointmentIds) {
      await db.delete(appointments).where(eq(appointments.id, apptId));
    }
  });

  it("P0-3: fails fast in production when JWT_SECRET or ENCRYPTION_KEY is missing/weak", () => {
    const prevEnv = process.env.NODE_ENV;
    const prevJwt = process.env.JWT_SECRET;
    const prevEnc = process.env.ENCRYPTION_KEY;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      delete process.env.JWT_SECRET;
      delete process.env.ENCRYPTION_KEY;

      expect(() => getJwtSecretString()).toThrow(/JWT_SECRET/);
      expect(() => deriveEncryptionKey()).toThrow(/ENCRYPTION_KEY/);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
      if (prevJwt !== undefined) process.env.JWT_SECRET = prevJwt;
      if (prevEnc !== undefined) process.env.ENCRYPTION_KEY = prevEnc;
    }
  });

  it("P0-3: supports revocable JWT sessions via jti and locks out brute-force login attempts", async () => {
    const token = await signSessionToken({
      sub: "00000000-0000-0000-0000-000000000001",
      email: "owner@vorantheus.com",
      fullName: "Test Owner",
      role: "OWNER",
      tenantId: "00000000-0000-0000-0000-000000000002",
      twoFactorVerified: true,
    });
    const decoded = await verifySessionToken(token);
    expect(decoded?.jti).toBeTruthy();

    const jti = decoded!.jti!;
    createdJtis.push(jti);
    expect(await isSessionRevoked(jti)).toBe(false);
    await revokeSessionToken({ jti, userId: null, exp: decoded?.exp });
    expect(await isSessionRevoked(jti)).toBe(true);

    // Rate limiting lockout after 8 consecutive failures
    for (let i = 0; i < 8; i++) {
      await recordLoginFailure(testRateKey);
    }
    const check = await checkLoginRateLimit(testRateKey);
    expect(check.allowed).toBe(false);
    expect(check.retryAfterSeconds).toBeGreaterThan(0);

    await clearLoginFailures(testRateKey);
    expect((await checkLoginRateLimit(testRateKey)).allowed).toBe(true);
  });

  it("P0-4: fails closed on CRON endpoints in production when CRON_SECRET is missing or wrong", () => {
    const prevEnv = process.env.NODE_ENV;
    const prevCron = process.env.CRON_SECRET;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      delete process.env.CRON_SECRET;

      const missingRes = verifyCronAuthorization(new Request("http://localhost/api/cron/reminders"));
      expect(missingRes?.status).toBe(503);

      process.env.CRON_SECRET = "super-secret-cron-token-123456";
      const badRes = verifyCronAuthorization(
        new Request("http://localhost/api/cron/reminders", {
          headers: { authorization: "Bearer wrong" },
        }),
      );
      expect(badRes?.status).toBe(401);

      const okRes = verifyCronAuthorization(
        new Request("http://localhost/api/cron/reminders", {
          headers: { authorization: "Bearer super-secret-cron-token-123456" },
        }),
      );
      expect(okRes).toBeNull();
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
      if (prevCron !== undefined) process.env.CRON_SECRET = prevCron;
      else delete process.env.CRON_SECRET;
    }
  });

  it("P0-1: enforces strict webhook secrets, amount/currency verification, and event_id idempotency", async () => {
    const prevSecret = process.env.STRIPE_WEBHOOK_SECRET;
    const secret = "whsec_p0_test_secret_12345";
    process.env.STRIPE_WEBHOOK_SECRET = secret;

    try {
      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.slug, "vorantheus-club"))
        .limit(1);
      const [barber] = await db
        .select()
        .from(barbers)
        .where(eq(barbers.tenantId, tenant.id))
        .limit(1);
      const [service] = await db
        .select()
        .from(services)
        .where(eq(services.tenantId, tenant.id))
        .limit(1);

      // Book a future weekday slot at 11:00 local Mexico City time (17:00Z)
      const target = new Date(Date.now() + 35 * 24 * 60 * 60 * 1000);
      if (target.getUTCDay() === 0) target.setUTCDate(target.getUTCDate() + 1);
      target.setUTCHours(17, 0, 0, 0);

      const booking = await createPublicBooking({
        tenantSlug: tenant.slug,
        barberId: barber.id,
        serviceId: service.id,
        startsAtIso: target.toISOString(),
        clientName: "Webhook P0 Client",
        clientPhone: "+525511002299",
      });
      createdAppointmentIds.push(booking.appointment.id);

      // Force deposit pending to test webhook settlement
      await db
        .update(appointments)
        .set({ depositCents: 10000, depositStatus: "PENDING", status: "PENDING" })
        .where(eq(appointments.id, booking.appointment.id));

      const eventId = `evt_p0_${Date.now()}`;
      createdEventIds.push(eventId);

      const makeSignedReq = (payload: object) => {
        const raw = JSON.stringify(payload);
        const ts = Math.floor(Date.now() / 1000);
        const sig = createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex");
        return new Request("http://localhost/api/webhooks/payments", {
          method: "POST",
          headers: { "stripe-signature": `t=${ts},v1=${sig}` },
          body: raw,
        });
      };

      // Rejects underpaid event (422)
      const underpaidRes = await webhookPost(
        makeSignedReq({
          id: `${eventId}_underpaid`,
          type: "checkout.session.completed",
          data: {
            object: {
              payment_status: "paid",
              amount_total: 100,
              currency: "mxn",
              metadata: {
                referenceType: "appointment_deposit",
                referenceId: booking.appointment.id,
              },
            },
          },
        }),
      );
      expect(underpaidRes.status).toBe(422);

      // Settles valid event once
      const okPayload = {
        id: eventId,
        type: "checkout.session.completed",
        data: {
          object: {
            payment_status: "paid",
            amount_total: 10000,
            currency: "mxn",
            metadata: {
              referenceType: "appointment_deposit",
              referenceId: booking.appointment.id,
            },
          },
        },
      };
      const firstRes = await webhookPost(makeSignedReq(okPayload));
      expect(firstRes.status).toBe(200);
      const firstJson = await firstRes.json();
      expect(firstJson.settled).toBe(true);
      expect(firstJson.duplicate).toBe(false);

      // Duplicate event_id is idempotent
      const dupRes = await webhookPost(makeSignedReq(okPayload));
      expect(dupRes.status).toBe(200);
      const dupJson = await dupRes.json();
      expect(dupJson.duplicate).toBe(true);
    } finally {
      if (prevSecret !== undefined) process.env.STRIPE_WEBHOOK_SECRET = prevSecret;
      else delete process.env.STRIPE_WEBHOOK_SECRET;
    }
  });

  it("P0-2 & P0-5: converts tenant timezone accurately, blocks off-hours bookings, verifies SSL CA & tenant isolation", async () => {
    // 09:00 America/Mexico_City (UTC-6) = 15:00 UTC
    const utc = zonedDateTimeToUtc("2027-01-15", "09:00", "America/Mexico_City");
    expect(utc.toISOString()).toBe("2027-01-15T15:00:00.000Z");
    const back = utcToZonedParts(utc, "America/Mexico_City");
    expect(back.labelHHMM).toBe("09:00");

    // Booking at 03:00 AM local Mexico City (09:00 UTC) must be rejected by server schedule check
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    const [barber] = await db
      .select()
      .from(barbers)
      .where(eq(barbers.tenantId, tenant.id))
      .limit(1);
    const [service] = await db
      .select()
      .from(services)
      .where(eq(services.tenantId, tenant.id))
      .limit(1);

    await expect(
      createPublicBooking({
        tenantSlug: tenant.slug,
        barberId: barber.id,
        serviceId: service.id,
        startsAtIso: "2027-01-15T09:00:00.000Z", // 03:00 AM Mexico City
        clientName: "Madrugada Client",
        clientPhone: "+525511002288",
      }),
    ).rejects.toThrow(BookingValidationError);

    // Expire pending deposits returns number cleanly
    expect(typeof (await expirePendingDeposits(30))).toBe("number");

    // P0-5: SSL CA config uses rejectUnauthorized: true when DATABASE_SSL_CA is set
    const prevCa = process.env.DATABASE_SSL_CA;
    try {
      process.env.DATABASE_SSL_CA = "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----";
      const ssl = resolveDbSslConfig("postgresql://postgres:x@aws-0.pooler.supabase.com:6543/postgres");
      expect(ssl?.rejectUnauthorized).toBe(true);
      expect(ssl?.ca).toContain("BEGIN CERTIFICATE");
    } finally {
      if (prevCa !== undefined) process.env.DATABASE_SSL_CA = prevCa;
      else delete process.env.DATABASE_SSL_CA;
    }

    // P0-5: Tenant isolation helper blocks cross-tenant access for OWNER/BARBER
    const ownerSession = {
      sub: "u1",
      email: "a@a.com",
      fullName: "Owner A",
      role: "OWNER" as const,
      tenantId: "tenant-A",
      twoFactorVerified: true,
    };
    expect(assertTenantScope(ownerSession, "tenant-A")).toBe(true);
    expect(assertTenantScope(ownerSession, "tenant-B")).toBe(false);
  });
});
