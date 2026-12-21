import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { barbers, barberSchedules } from "@/db/schema";

export interface OpeningDayRow {
  dayOfWeek: number; // 0 = Sun ... 6 = Sat
  openTime: string; // HH:MM
  closeTime: string; // HH:MM
  isOpen: boolean;
}

const DEFAULT_OPENING_HOURS: OpeningDayRow[] = Array.from({ length: 7 }, (_, dayOfWeek) => ({
  dayOfWeek,
  openTime: "09:00",
  closeTime: "20:00",
  isOpen: dayOfWeek !== 0,
}));

const SHORT_DAYS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

let ensuredTable = false;

async function ensureOpeningHoursTable(): Promise<void> {
  if (ensuredTable) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS tenant_opening_hours (
      tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      day_of_week smallint NOT NULL,
      open_time varchar(5) NOT NULL DEFAULT '09:00',
      close_time varchar(5) NOT NULL DEFAULT '20:00',
      is_open boolean NOT NULL DEFAULT true,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id, day_of_week)
    )
  `);
  ensuredTable = true;
}

export async function getTenantOpeningHours(tenantId: string): Promise<OpeningDayRow[]> {
  try {
    await ensureOpeningHoursTable();
    const res = await db.execute(sql`
      SELECT day_of_week, open_time, close_time, is_open
      FROM tenant_opening_hours
      WHERE tenant_id = ${tenantId}::uuid
      ORDER BY day_of_week ASC
    `);

    const rows = (res.rows ?? []) as {
      day_of_week: number;
      open_time: string;
      close_time: string;
      is_open: boolean;
    }[];

    if (rows.length === 7) {
      return rows.map((r) => ({
        dayOfWeek: Number(r.day_of_week),
        openTime: String(r.open_time).slice(0, 5),
        closeTime: String(r.close_time).slice(0, 5),
        isOpen: Boolean(r.is_open),
      }));
    }
  } catch {
    // Fall back gracefully to barberSchedules or defaults if table cannot be queried
  }

  // Fallback: infer from existing barber schedules if present
  const existing = await db
    .select()
    .from(barberSchedules)
    .where(eq(barberSchedules.tenantId, tenantId));

  if (existing.length > 0) {
    const byDay = new Map<number, OpeningDayRow>();
    for (const row of existing) {
      const prev = byDay.get(row.dayOfWeek);
      if (!prev) {
        byDay.set(row.dayOfWeek, {
          dayOfWeek: row.dayOfWeek,
          openTime: row.startTime,
          closeTime: row.endTime,
          isOpen: row.isWorking,
        });
      } else if (row.isWorking) {
        byDay.set(row.dayOfWeek, {
          dayOfWeek: row.dayOfWeek,
          openTime: row.startTime < prev.openTime ? row.startTime : prev.openTime,
          closeTime: row.endTime > prev.closeTime ? row.endTime : prev.closeTime,
          isOpen: true,
        });
      }
    }
    return DEFAULT_OPENING_HOURS.map((def) => byDay.get(def.dayOfWeek) ?? def);
  }

  return DEFAULT_OPENING_HOURS.map((d) => ({ ...d }));
}

export async function saveTenantOpeningHours(params: {
  tenantId: string;
  days: OpeningDayRow[];
  applyToBarbers: boolean;
}): Promise<{ days: OpeningDayRow[]; syncedBarbersCount: number }> {
  await ensureOpeningHoursTable();

  const sorted = [...params.days].sort((a, b) => a.dayOfWeek - b.dayOfWeek);

  for (const d of sorted) {
    await db.execute(sql`
      INSERT INTO tenant_opening_hours (tenant_id, day_of_week, open_time, close_time, is_open, updated_at)
      VALUES (${params.tenantId}::uuid, ${d.dayOfWeek}, ${d.openTime}, ${d.closeTime}, ${d.isOpen}, now())
      ON CONFLICT (tenant_id, day_of_week) DO UPDATE SET
        open_time = EXCLUDED.open_time,
        close_time = EXCLUDED.close_time,
        is_open = EXCLUDED.is_open,
        updated_at = now()
    `);
  }

  let syncedBarbersCount = 0;
  if (params.applyToBarbers) {
    const activeBarbers = await db
      .select({ id: barbers.id })
      .from(barbers)
      .where(and(eq(barbers.tenantId, params.tenantId), eq(barbers.isActive, true)));

    for (const b of activeBarbers) {
      await db
        .delete(barberSchedules)
        .where(and(eq(barberSchedules.tenantId, params.tenantId), eq(barberSchedules.barberId, b.id)));
      for (const d of sorted) {
        await db.insert(barberSchedules).values({
          tenantId: params.tenantId,
          barberId: b.id,
          dayOfWeek: d.dayOfWeek,
          startTime: d.openTime,
          endTime: d.closeTime,
          isWorking: d.isOpen,
        });
      }
      syncedBarbersCount += 1;
    }
  }

  return { days: sorted, syncedBarbersCount };
}

export function formatOpeningHoursSummary(days: OpeningDayRow[]): string {
  // Display Mon..Sat..Sun order
  const order = [1, 2, 3, 4, 5, 6, 0];
  const ordered = order
    .map((dow) => days.find((d) => d.dayOfWeek === dow))
    .filter((d): d is OpeningDayRow => Boolean(d));

  const openDays = ordered.filter((d) => d.isOpen);
  if (openDays.length === 0) return "Cerrado temporalmente";

  const groups: { days: number[]; label: string }[] = [];
  for (const d of ordered) {
    const label = d.isOpen ? `${d.openTime}–${d.closeTime}` : "Cerrado";
    const last = groups[groups.length - 1];
    if (last && last.label === label) {
      last.days.push(d.dayOfWeek);
    } else {
      groups.push({ days: [d.dayOfWeek], label });
    }
  }

  return groups
    .map((g) => {
      const first = SHORT_DAYS[g.days[0]];
      const last = SHORT_DAYS[g.days[g.days.length - 1]];
      const daySpan = g.days.length > 1 ? `${first}–${last}` : first;
      return `${daySpan} ${g.label}`;
    })
    .join(" · ");
}
