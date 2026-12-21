import { createHmac } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { appointments, barbers, notificationLogs, services, tenants } from "@/db/schema";
import { createCheckoutLink, verifyStripeWebhookSignature } from "@/lib/integrations/payments";
import { createPublicBooking } from "@/modules/booking/service";
import { runUpcomingRemindersJob } from "@/modules/cron/reminders";

describe("Block 1: Live Payment Webhooks, Checkout Adapter & Idempotent 24h Reminders Cron", () => {
  const createdAppointmentIds: string[] = [];

  afterAll(async () => {
    for (const id of createdAppointmentIds) {
      await db.delete(notificationLogs).where(eq(notificationLogs.appointmentId, id));
      await db.delete(appointments).where(eq(appointments.id, id));
    }
  });

  it("verifies Stripe HMAC-SHA256 webhook signatures accurately", () => {
    const secret = "whsec_test_vorantheus_secret";
    const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac("sha256", secret).update(`${ts}.${body}`, "utf8").digest("hex");

    expect(verifyStripeWebhookSignature(body, `t=${ts},v1=${sig}`, secret)).toBe(true);
    expect(verifyStripeWebhookSignature(body, `t=${ts},v1=${"0".repeat(64)}`, secret)).toBe(false);
    expect(verifyStripeWebhookSignature(body, null, secret)).toBe(false);
    expect(verifyStripeWebhookSignature(body, `t=${ts},v1=${sig},v1=${"0".repeat(64)}`, secret)).toBe(true);
    expect(verifyStripeWebhookSignature(body, `t=${ts},t=${ts},v1=${sig}`, secret)).toBe(false);
    expect(verifyStripeWebhookSignature(body, `t=${ts},v1=${sig}00`, secret)).toBe(false);
    for (const offset of [-601, 601]) {
      const stale = Number(ts) + offset;
      const staleSig = createHmac("sha256", secret).update(`${stale}.${body}`).digest("hex");
      expect(verifyStripeWebhookSignature(body, `t=${stale},v1=${staleSig}`, secret)).toBe(false);
    }
  });

  it("creates sandbox checkout link cleanly when PAYMENTS_MODE is sandbox", async () => {
    const link = await createCheckoutLink({
      amountCents: 45000,
      currency: "MXN",
      description: "Corte Signature",
      referenceType: "pos_sale",
      referenceId: "sale-123",
    });
    expect(link.provider).toBe("sandbox");
    expect(link.url).toContain("/pay/sandbox/lnk_");
  });

  it("never returns a sandbox link for a checkout claim bound to a connected account", async () => {
    await expect(createCheckoutLink({
      tenantId: "00000000-0000-4000-8000-000000000001",
      amountCents: 1000,
      currency: "MXN",
      description: "Productos",
      referenceType: "pos_sale",
      referenceId: "sale-123",
      requiredAccount: { id: "00000000-0000-4000-8000-000000000002", provider: "stripe" },
    })).rejects.toMatchObject({ status: 503 });
  });

  it("dispatches 24h upcoming appointment reminders idempotently without duplicates", async () => {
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

    // Pick a working weekday 16:00Z (10:00 AM Mexico City) so test passes even on Sundays
    const targetSlot = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    if (targetSlot.getUTCDay() === 0) targetSlot.setUTCDate(targetSlot.getUTCDate() + 1);
    targetSlot.setUTCHours(16, 0, 0, 0);

    const created = await createPublicBooking({
      tenantSlug: tenant.slug,
      barberId: barber.id,
      serviceId: service.id,
      startsAtIso: targetSlot.toISOString(),
      clientName: "Carlos Mendoza",
      clientPhone: "+525511223344",
      clientEmail: "cliente@vorantheus.com",
    });
    createdAppointmentIds.push(created.appointment.id);

    const simulatedNow = new Date(targetSlot.getTime() - 6 * 60 * 60 * 1000);
    const pair = await Promise.all([runUpcomingRemindersJob(simulatedNow), runUpcomingRemindersJob(simulatedNow)]);
    expect(pair.reduce((sum, run) => sum + run.remindersSent, 0)).toBeGreaterThanOrEqual(1);
    const logs = await db.select().from(notificationLogs).where(and(eq(notificationLogs.appointmentId, created.appointment.id), eq(notificationLogs.template, "booking_reminder_24h")));
    expect(logs.map((log) => log.channel).sort()).toEqual(["EMAIL", "WHATSAPP"]);

    const secondRun = await runUpcomingRemindersJob(simulatedNow);
    expect(secondRun.remindersSent).toBe(0);
    expect(secondRun.skippedAlreadySent).toBeGreaterThanOrEqual(1);
  });
});
