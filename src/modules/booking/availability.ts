import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { db } from "@/db";
import { appointments, barberSchedules, timeBlocks } from "@/db/schema";

export interface TimeInterval {
  startsAt: Date;
  endsAt: Date;
}

export interface AvailabilitySlot {
  startsAt: string;
  endsAt: string;
  label: string;
}

function parseHHMM(hhmm: string): { hours: number; minutes: number } {
  const [h, m] = hhmm.split(":").map(Number);
  return { hours: h || 0, minutes: m || 0 };
}

export function intervalsOverlap(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart < bEnd && aEnd > bStart;
}

/**
 * Pure slot generator for a given date (YYYY-MM-DD in UTC), schedule window,
 * service duration, and busy intervals (existing appointments + time blocks).
 */
export function computeAvailableSlots(params: {
  dateYmd: string;
  scheduleStart: string;
  scheduleEnd: string;
  durationMinutes: number;
  busyIntervals: TimeInterval[];
  stepMinutes?: number;
  now?: Date;
}): AvailabilitySlot[] {
  const step = params.stepMinutes ?? 30;
  const [year, month, day] = params.dateYmd.split("-").map(Number);
  if (!year || !month || !day) return [];

  const { hours: startH, minutes: startM } = parseHHMM(params.scheduleStart);
  const { hours: endH, minutes: endM } = parseHHMM(params.scheduleEnd);

  const windowStart = new Date(Date.UTC(year, month - 1, day, startH, startM, 0, 0));
  const windowEnd = new Date(Date.UTC(year, month - 1, day, endH, endM, 0, 0));
  const now = params.now ?? new Date();

  const slots: AvailabilitySlot[] = [];
  let cursor = new Date(windowStart);

  while (cursor.getTime() + params.durationMinutes * 60_000 <= windowEnd.getTime()) {
    const slotEnd = new Date(cursor.getTime() + params.durationMinutes * 60_000);
    const isFuture = cursor.getTime() > now.getTime() + 5 * 60_000;

    if (isFuture) {
      const hasConflict = params.busyIntervals.some((busy) =>
        intervalsOverlap(cursor, slotEnd, busy.startsAt, busy.endsAt),
      );
      if (!hasConflict) {
        const hh = String(cursor.getUTCHours()).padStart(2, "0");
        const mm = String(cursor.getUTCMinutes()).padStart(2, "0");
        slots.push({
          startsAt: cursor.toISOString(),
          endsAt: slotEnd.toISOString(),
          label: `${hh}:${mm}`,
        });
      }
    }

    cursor = new Date(cursor.getTime() + step * 60_000);
  }

  return slots;
}

export async function getBarberAvailabilityForDate(params: {
  tenantId: string;
  barberId: string;
  dateYmd: string;
  durationMinutes: number;
  excludeAppointmentId?: string;
}): Promise<AvailabilitySlot[]> {
  const [year, month, day] = params.dateYmd.split("-").map(Number);
  if (!year || !month || !day) return [];

  const dayStart = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
  const dayEnd = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
  const dayOfWeek = dayStart.getUTCDay();

  const [schedule] = await db
    .select()
    .from(barberSchedules)
    .where(
      and(
        eq(barberSchedules.tenantId, params.tenantId),
        eq(barberSchedules.barberId, params.barberId),
        eq(barberSchedules.dayOfWeek, dayOfWeek),
      ),
    )
    .limit(1);

  if (!schedule || !schedule.isWorking) {
    return [];
  }

  const [existingAppointments, blocks] = await Promise.all([
    db
      .select({
        id: appointments.id,
        startsAt: appointments.startsAt,
        endsAt: appointments.endsAt,
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.tenantId, params.tenantId),
          eq(appointments.barberId, params.barberId),
          inArray(appointments.status, ["PENDING", "CONFIRMED", "IN_PROGRESS"]),
          gte(appointments.endsAt, dayStart),
          lte(appointments.startsAt, dayEnd),
        ),
      ),
    db
      .select({
        startsAt: timeBlocks.startsAt,
        endsAt: timeBlocks.endsAt,
      })
      .from(timeBlocks)
      .where(
        and(
          eq(timeBlocks.tenantId, params.tenantId),
          eq(timeBlocks.barberId, params.barberId),
          gte(timeBlocks.endsAt, dayStart),
          lte(timeBlocks.startsAt, dayEnd),
        ),
      ),
  ]);

  const busyIntervals: TimeInterval[] = [
    ...existingAppointments
      .filter((a) => a.id !== params.excludeAppointmentId)
      .map((a) => ({ startsAt: a.startsAt, endsAt: a.endsAt })),
    ...blocks.map((b) => ({ startsAt: b.startsAt, endsAt: b.endsAt })),
  ];

  return computeAvailableSlots({
    dateYmd: params.dateYmd,
    scheduleStart: schedule.startTime,
    scheduleEnd: schedule.endTime,
    durationMinutes: params.durationMinutes,
    busyIntervals,
  });
}
