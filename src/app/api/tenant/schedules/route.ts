import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit";
import {
  formatOpeningHoursSummary,
  getTenantOpeningHours,
  saveTenantOpeningHours,
} from "@/modules/schedules/service";

const daySchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6),
  openTime: z.string().regex(/^\d{2}:\d{2}$/),
  closeTime: z.string().regex(/^\d{2}:\d{2}$/),
  isOpen: z.boolean(),
});

const putSchema = z.object({
  days: z.array(daySchema).length(7),
  applyToBarbers: z.boolean().default(true),
});

export async function GET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "directory");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const days = await getTenantOpeningHours(auth.session.tenantId);
  return NextResponse.json({
    days,
    summary: formatOpeningHoursSummary(days),
  });
}

export async function PUT(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = putSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Formato de horarios inválido" }, { status: 400 });
  }

  const seenDays = new Set<number>();
  for (const d of parsed.data.days) {
    if (seenDays.has(d.dayOfWeek)) {
      return NextResponse.json({ error: "Días duplicados en el horario" }, { status: 400 });
    }
    seenDays.add(d.dayOfWeek);
    if (d.isOpen && d.openTime >= d.closeTime) {
      return NextResponse.json(
        { error: "La hora de cierre debe ser posterior a la hora de apertura." },
        { status: 400 },
      );
    }
  }

  const result = await saveTenantOpeningHours({
    tenantId: auth.session.tenantId,
    days: parsed.data.days,
    applyToBarbers: parsed.data.applyToBarbers,
  });

  await recordAuditLog({
    tenantId: auth.session.tenantId,
    actorUserId: auth.session.sub,
    action: "TENANT_OPENING_HOURS_UPDATED",
    entityType: "tenant",
    entityId: auth.session.tenantId,
    metadata: {
      applyToBarbers: parsed.data.applyToBarbers,
      syncedBarbersCount: result.syncedBarbersCount,
      summary: formatOpeningHoursSummary(result.days),
    },
  });

  return NextResponse.json({
    days: result.days,
    syncedBarbersCount: result.syncedBarbersCount,
    summary: formatOpeningHoursSummary(result.days),
  });
}
