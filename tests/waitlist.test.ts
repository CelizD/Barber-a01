import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  barbers,
  notificationLogs,
  services,
  tenants,
  waitlistEntries,
} from "@/db/schema";
import { cancelBookingByToken, createPublicBooking } from "@/modules/booking/service";
import { joinWaitlist, matchesTimeWindow } from "@/modules/waitlist/service";

describe("Module 15: Smart Waitlist & Auto-Notify on Cancellation", () => {
  const createdAppointmentIds: string[] = [];
  const createdWaitlistIds: string[] = [];

  afterAll(async () => {
    for (const id of createdWaitlistIds) {
      await db.delete(waitlistEntries).where(eq(waitlistEntries.id, id));
    }
    for (const id of createdAppointmentIds) {
      await db.delete(notificationLogs).where(eq(notificationLogs.appointmentId, id));
      await db.delete(appointments).where(eq(appointments.id, id));
    }
  });

  it("matches time windows accurately", () => {
    expect(matchesTimeWindow(new Date("2027-08-10T10:00:00.000Z"), "MORNING", "UTC")).toBe(true);
    expect(matchesTimeWindow(new Date("2027-08-10T10:00:00.000Z"), "AFTERNOON", "UTC")).toBe(false);
    expect(matchesTimeWindow(new Date("2027-08-10T14:30:00.000Z"), "AFTERNOON", "UTC")).toBe(true);
    expect(matchesTimeWindow(new Date("2027-08-10T18:30:00.000Z"), "EVENING", "UTC")).toBe(true);
    expect(matchesTimeWindow(new Date("2027-08-10T18:30:00.000Z"), "ANY", "UTC")).toBe(true);
  });

  it("automatically notifies matching waitlist clients when an appointment is cancelled", async () => {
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

    // 1. Book a working-hour slot on Tuesday 2027-08-10 (16:00Z = 10:00 AM Mexico City)
    const booking = await createPublicBooking({
      tenantSlug: tenant.slug,
      barberId: barber.id,
      serviceId: service.id,
      startsAtIso: "2027-08-10T16:00:00.000Z",
      clientName: "Carlos Mendoza",
      clientPhone: "+525511223344",
    });
    createdAppointmentIds.push(booking.appointment.id);

    // 2. Another client joins the smart waitlist for 2027-08-10
    const waitEntry = await joinWaitlist({
      tenantSlug: tenant.slug,
      serviceId: service.id,
      barberId: barber.id,
      desiredDate: "2027-08-10",
      preferredTimeWindow: "ANY",
      clientName: "Andrés Esperando",
      clientPhone: "+525577889900",
      clientEmail: "andres.wait@example.com",
    });
    createdWaitlistIds.push(waitEntry.id);
    expect(waitEntry.status).toBe("WAITING");

    // 3. First client cancels -> waitlist client must automatically become NOTIFIED
    await cancelBookingByToken(booking.appointment.manageToken);

    const [reloaded] = await db
      .select()
      .from(waitlistEntries)
      .where(eq(waitlistEntries.id, waitEntry.id))
      .limit(1);

    expect(reloaded.status).toBe("NOTIFIED");
    expect(reloaded.notifiedAt).not.toBeNull();

    const sentAlerts = await db
      .select()
      .from(notificationLogs)
      .where(
        and(
          eq(notificationLogs.tenantId, tenant.id),
          eq(notificationLogs.template, "waitlist_slot_opened"),
          eq(notificationLogs.recipient, "+525577889900"),
        ),
      );
    expect(sentAlerts.length).toBeGreaterThanOrEqual(1);
  });
});
