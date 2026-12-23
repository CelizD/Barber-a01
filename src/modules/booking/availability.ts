import { and, eq, gt, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { appointments, barberSchedules, tenants, timeBlocks } from "@/db/schema";

export interface TimeInterval {
  startsAt: Date;
  endsAt: Date;
}

export interface AvailabilitySlot {
  startsAt: string;
  endsAt: string;
  label: string;
}

export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value && Number(value.slice(0, 4)) >= 1000;
}

function isClockTime(value: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function parseHHMM(hhmm: string): { hours: number; minutes: number } {
  const [h, m] = hhmm.split(":").map(Number);
  return { hours: h || 0, minutes: m || 0 };
}

export function intervalsOverlap(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart < bEnd && aEnd > bStart;
}

function getTimeZoneOffsetMs(utcDate: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = dtf.formatToParts(utcDate);
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = Number(p.value);
  }
  const asUtcMs = Date.UTC(
    map.year,
    (map.month || 1) - 1,
    map.day || 1,
    map.hour === 24 ? 0 : map.hour || 0,
    map.minute || 0,
    map.second || 0,
  );
  return asUtcMs - utcDate.getTime();
}

/**
 * Converts a local wall-clock date (YYYY-MM-DD) + time (HH:MM) in an IANA timeZone
 * (e.g. "America/Mexico_City") into the exact UTC Date instant.
 */
export function zonedDateTimeToUtc(dateYmd: string, hhmm: string, timeZone: string): Date {
  const [year, month, day] = dateYmd.split("-").map(Number);
  const { hours, minutes } = parseHHMM(hhmm);
  const naiveUtcMs = Date.UTC(year, month - 1, day, hours, minutes, 0, 0);
  if (!timeZone || timeZone === "UTC") {
    return new Date(naiveUtcMs);
  }
  const offset1 = getTimeZoneOffsetMs(new Date(naiveUtcMs), timeZone);
  const candidate = new Date(naiveUtcMs - offset1);
  const offset2 = getTimeZoneOffsetMs(candidate, timeZone);
  return new Date(naiveUtcMs - offset2);
}

/**
 * Converts a UTC Date instant into local calendar parts for an IANA timeZone.
 */
export function utcToZonedParts(date: Date, timeZone: string): {
  dateYmd: string;
  dayOfWeek: number;
  minutesOfDay: number;
  labelHHMM: string;
} {
  const tz = timeZone || "UTC";
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = dtf.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const h = Number(map.hour) === 24 ? 0 : Number(map.hour || 0);
  const m = Number(map.minute || 0);
  const hh = String(h).padStart(2, "0");
  const mm = String(m).padStart(2, "0");
  return {
    dateYmd: `${map.year}-${map.month}-${map.day}`,
    dayOfWeek: weekdayMap[map.weekday] ?? date.getUTCDay(),
    minutesOfDay: h * 60 + m,
    labelHHMM: `${hh}:${mm}`,
  };
}

/**
 * Pure slot generator for a given date (YYYY-MM-DD in tenant timezone), schedule window,
 * service duration, and busy intervals (existing appointments + time blocks).
 */
export function computeAvailableSlots(params: {
  dateYmd: string;
  scheduleStart: string;
  scheduleEnd: string;
  durationMinutes: number;
  busyIntervals: TimeInterval[];
  timeZone?: string;
  stepMinutes?: number;
  now?: Date;
}): AvailabilitySlot[] {
  const step = params.stepMinutes ?? 30;
  const tz = params.timeZone ?? "UTC";
  if (!Number.isSafeInteger(step) || step <= 0 || !Number.isSafeInteger(params.durationMinutes) || params.durationMinutes <= 0) return [];
  if (!isCalendarDate(params.dateYmd) || !isClockTime(params.scheduleStart) || !isClockTime(params.scheduleEnd)) return [];
  const windowStart = zonedDateTimeToUtc(params.dateYmd, params.scheduleStart, tz);
  const windowEnd = zonedDateTimeToUtc(params.dateYmd, params.scheduleEnd, tz);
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
        const local = utcToZonedParts(cursor, tz);
        slots.push({
          startsAt: cursor.toISOString(),
          endsAt: slotEnd.toISOString(),
          label: local.labelHHMM,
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
  timeZone?: string;
}): Promise<AvailabilitySlot[]> {
  if (!isCalendarDate(params.dateYmd)) return [];
  const [year, month, day] = params.dateYmd.split("-").map(Number);

  const timeZone = params.timeZone || (await db
    .select({ timezone: tenants.timezone })
    .from(tenants)
    .where(eq(tenants.id, params.tenantId))
    .limit(1))[0]?.timezone || "America/Mexico_City";

  const dayStart = zonedDateTimeToUtc(params.dateYmd, "00:00", timeZone);
  // Local midnight of the next calendar day, including 23/25-hour DST days.
  const nextDate = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
  const dayEnd = zonedDateTimeToUtc(nextDate, "00:00", timeZone);
  const dayOfWeek = utcToZonedParts(
    zonedDateTimeToUtc(params.dateYmd, "12:00", timeZone),
    timeZone,
  ).dayOfWeek;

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
          // Match the partial GiST exclusion index, including its fixed predicate.
          // Half-open ranges retain exactly the existing strict overlap semantics.
          sql`${appointments.status} IN ('PENDING','CONFIRMED','IN_PROGRESS')`,
          sql`tstzrange(${appointments.startsAt}, ${appointments.endsAt}, '[)') &&
            tstzrange(${dayStart.toISOString()}::timestamptz, ${dayEnd.toISOString()}::timestamptz, '[)')`,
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
          gt(timeBlocks.endsAt, dayStart),
          lt(timeBlocks.startsAt, dayEnd),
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
    timeZone,
  });
}

/**
 * Server-side validation that a requested [startsAt, endsAt) slot falls within the
 * barber's working schedule in the tenant's timezone and does not overlap any time blocks.
 */
export async function validateSlotAgainstBarberSchedule(params: {
  tenantId: string;
  barberId: string;
  timeZone: string;
  startsAt: Date;
  endsAt: Date;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!Number.isFinite(params.startsAt.getTime()) || !Number.isFinite(params.endsAt.getTime()) || params.endsAt <= params.startsAt) {
    return { ok: false, reason: "Intervalo de cita inválido" };
  }
  const localStart = utcToZonedParts(params.startsAt, params.timeZone);
  const localEnd = utcToZonedParts(params.endsAt, params.timeZone);

  if (localStart.dateYmd !== localEnd.dateYmd) {
    return { ok: false, reason: "La cita debe iniciar y terminar el mismo día laboral" };
  }

  const [schedule] = await db
    .select()
    .from(barberSchedules)
    .where(
      and(
        eq(barberSchedules.tenantId, params.tenantId),
        eq(barberSchedules.barberId, params.barberId),
        eq(barberSchedules.dayOfWeek, localStart.dayOfWeek),
      ),
    )
    .limit(1);

  if (!schedule || !schedule.isWorking) {
    return { ok: false, reason: "El barbero no labora en el día seleccionado" };
  }

  const startParsed = parseHHMM(schedule.startTime);
  const endParsed = parseHHMM(schedule.endTime);
  const schedStartMin = startParsed.hours * 60 + startParsed.minutes;
  const schedEndMin = endParsed.hours * 60 + endParsed.minutes;

  if (localStart.minutesOfDay < schedStartMin || localEnd.minutesOfDay > schedEndMin) {
    return {
      ok: false,
      reason: `Horario fuera de jornada del barbero (${schedule.startTime}–${schedule.endTime})`,
    };
  }

  const blocks = await db
    .select({ id: timeBlocks.id })
    .from(timeBlocks)
    .where(
      and(
        eq(timeBlocks.tenantId, params.tenantId),
        eq(timeBlocks.barberId, params.barberId),
        lt(timeBlocks.startsAt, params.endsAt),
        gt(timeBlocks.endsAt, params.startsAt),
      ),
    )
    .limit(1);

  if (blocks.length > 0) {
    return { ok: false, reason: "El barbero tiene ese horario bloqueado" };
  }

  return { ok: true };
}
