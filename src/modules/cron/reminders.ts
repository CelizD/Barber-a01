import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db, pool } from "@/db";
import { appointments, barbers, clients, services, tenants } from "@/db/schema";
import { formatAppointmentDateTime } from "@/lib/format";
import { dispatchNotification } from "@/lib/integrations/notifications";

export interface ReminderRunResult {
  checkedAppointments: number;
  remindersSent: number;
  skippedAlreadySent: number;
  failed: number;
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
      timeZone: tenants.timezone,
      locale: tenants.locale,
      startsAt: appointments.startsAt,
      manageToken: appointments.manageToken,
      barberName: barbers.displayName,
      serviceName: services.name,
      clientName: sql<string>`coalesce(${appointments.bookingContactName}, ${clients.fullName})`,
      clientPhone: sql<string>`coalesce(${appointments.bookingContactPhone}, ${clients.phone})`,
      clientEmail: sql<
        string | null
      >`case when ${appointments.bookingContactPhone} is not null then ${appointments.bookingContactEmail} else ${clients.email} end`,
    })
    .from(appointments)
    .innerJoin(tenants, eq(appointments.tenantId, tenants.id))
    .innerJoin(
      barbers,
      and(eq(appointments.barberId, barbers.id), eq(appointments.tenantId, barbers.tenantId)),
    )
    .innerJoin(
      services,
      and(eq(appointments.serviceId, services.id), eq(appointments.tenantId, services.tenantId)),
    )
    .innerJoin(
      clients,
      and(eq(appointments.clientId, clients.id), eq(appointments.tenantId, clients.tenantId)),
    )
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
  let failed = 0;

  for (const appt of upcoming) {
    const payload = {
      tenantName: appt.tenantName,
      clientName: appt.clientName,
      barberName: appt.barberName,
      serviceName: appt.serviceName,
      startsAt: appt.startsAt.toISOString(),
      startsAtLabel: formatAppointmentDateTime(appt.startsAt, appt.timeZone, appt.locale),
      manageUrl: `${appUrl}/b/${appt.tenantSlug}/booking/${appt.manageToken}`,
    };

    const channels = [
      { channel: "WHATSAPP" as const, recipient: appt.clientPhone },
      ...(appt.clientEmail ? [{ channel: "EMAIL" as const, recipient: appt.clientEmail }] : []),
    ];
    let sent = false;
    let claimed = false;
    for (const { channel, recipient } of channels) {
      const claim = await pool.query(
        `INSERT INTO public.cron_reminder_deliveries(appointment_id,channel)
         SELECT id,$2 FROM public.appointments WHERE id=$1 AND tenant_id=$3
           AND status IN ('CONFIRMED','PENDING') AND starts_at=$4
         ON CONFLICT DO NOTHING RETURNING appointment_id`,
        [appt.appointmentId, channel, appt.tenantId, appt.startsAt],
      );
      if (!claim.rowCount) continue;
      claimed = true;
      const status = await dispatchNotification({
        tenantId: appt.tenantId,
        appointmentId: appt.appointmentId,
        channel,
        recipient,
        template: "booking_reminder_24h",
        payload,
      });
      const finish = await pool.query(
        "UPDATE public.cron_reminder_deliveries SET status=$3,finished_at=now() WHERE appointment_id=$1 AND channel=$2 AND status='CLAIMED'",
        [appt.appointmentId, channel, status],
      );
      if (finish.rowCount !== 1) throw new Error("REMINDER_FINISH_NOT_CONFIRMED");
      if (status === "FAILED") failed++;
      else sent = true;
    }
    if (sent) remindersSent++;
    if (!claimed) skippedAlreadySent++;
  }

  return {
    checkedAppointments: upcoming.length,
    remindersSent,
    skippedAlreadySent,
    failed,
  };
}
