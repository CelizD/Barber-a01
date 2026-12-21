import { and, eq, gte, inArray, lte , sql } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  barbers,
  clients,
  notificationLogs,
  services,
  tenants,
} from "@/db/schema";
import { dispatchNotification } from "@/lib/integrations/notifications";

export interface ReminderRunResult {
  checkedAppointments: number;
  remindersSent: number;
  skippedAlreadySent: number;
}

/**
 * Finds confirmed/pending appointments starting in the next 24 hours and dispatches
 * idempotent WhatsApp + Email reminders (never sends duplicates for the same appointment).
 */
export async function runUpcomingRemindersJob(now = new Date()): Promise<ReminderRunResult> {
  const windowEnd = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  const upcoming = await db
    .select({
      appointmentId: appointments.id,
      tenantId: appointments.tenantId,
      tenantName: tenants.name,
      tenantSlug: tenants.slug,
      startsAt: appointments.startsAt,
      manageToken: appointments.manageToken,
      barberName: barbers.displayName,
      serviceName: services.name,
      clientName: sql<string>`coalesce(${appointments.bookingContactName}, ${clients.fullName})`,
      clientPhone: sql<string>`coalesce(${appointments.bookingContactPhone}, ${clients.phone})`,
      clientEmail: sql<string | null>`case when ${appointments.bookingContactPhone} is not null then ${appointments.bookingContactEmail} else ${clients.email} end`,
    })
    .from(appointments)
    .innerJoin(tenants, eq(appointments.tenantId, tenants.id))
    .innerJoin(barbers, and(eq(appointments.barberId, barbers.id), eq(appointments.tenantId, barbers.tenantId)))
    .innerJoin(services, and(eq(appointments.serviceId, services.id), eq(appointments.tenantId, services.tenantId)))
    .innerJoin(clients, and(eq(appointments.clientId, clients.id), eq(appointments.tenantId, clients.tenantId)))
    .where(
      and(
        eq(tenants.status, "ACTIVE"),
        inArray(appointments.status, ["CONFIRMED", "PENDING"]),
        gte(appointments.startsAt, now),
        lte(appointments.startsAt, windowEnd),
      ),
    );

  const appUrl = process.env.APP_URL ?? "http://localhost:3000";
  let remindersSent = 0;
  let skippedAlreadySent = 0;

  for (const appt of upcoming) {
    const alreadySent = await db
      .select({ id: notificationLogs.id })
      .from(notificationLogs)
      .where(
        and(
          eq(notificationLogs.appointmentId, appt.appointmentId),
          eq(notificationLogs.template, "booking_reminder_24h"),
        ),
      )
      .limit(1);

    if (alreadySent.length > 0) {
      skippedAlreadySent += 1;
      continue;
    }

    const payload = {
      tenantName: appt.tenantName,
      clientName: appt.clientName,
      barberName: appt.barberName,
      serviceName: appt.serviceName,
      startsAt: appt.startsAt.toISOString(),
      manageUrl: `${appUrl}/b/${appt.tenantSlug}/booking/${appt.manageToken}`,
    };

    await dispatchNotification({
      tenantId: appt.tenantId,
      appointmentId: appt.appointmentId,
      channel: "WHATSAPP",
      recipient: appt.clientPhone,
      template: "booking_reminder_24h",
      payload,
    });

    if (appt.clientEmail) {
      await dispatchNotification({
        tenantId: appt.tenantId,
        appointmentId: appt.appointmentId,
        channel: "EMAIL",
        recipient: appt.clientEmail,
        template: "booking_reminder_24h",
        payload,
      });
    }

    remindersSent += 1;
  }

  return {
    checkedAppointments: upcoming.length,
    remindersSent,
    skippedAlreadySent,
  };
}
