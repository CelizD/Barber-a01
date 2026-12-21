import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { barbers, barberSchedules } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { resolveActiveBarberId } from "@/lib/auth/barber-scope";
import { recordAuditLog } from "@/lib/audit";

const daySchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  endTime: z.string().regex(/^\d{2}:\d{2}$/),
  isWorking: z.boolean(),
});

const putScheduleSchema = z.object({
  days: z.array(daySchema).length(7),
});

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole(["OWNER", "BARBER"], "directory");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const { id: barberId } = await context.params;
  if (!z.string().uuid().safeParse(barberId).success) return NextResponse.json({ error: "Barbero no encontrado" }, { status: 404 });
  if (auth.session.role === "BARBER" && await resolveActiveBarberId(auth.session) !== barberId) {
    return NextResponse.json({ error: "Barbero no encontrado" }, { status: 404 });
  }
  const [barber] = await db.select({ id: barbers.id }).from(barbers)
    .where(and(eq(barbers.id, barberId), eq(barbers.tenantId, auth.session.tenantId))).limit(1);
  if (!barber) return NextResponse.json({ error: "Barbero no encontrado" }, { status: 404 });
  const rows = await db
    .select()
    .from(barberSchedules)
    .where(
      and(
        eq(barberSchedules.tenantId, auth.session.tenantId),
        eq(barberSchedules.barberId, barberId),
      ),
    )
    .orderBy(asc(barberSchedules.dayOfWeek));

  return NextResponse.json({ days: rows });
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const { id: barberId } = await context.params;
  if (!z.string().uuid().safeParse(barberId).success) return NextResponse.json({ error: "Barbero no encontrado" }, { status: 404 });
  const [barber] = await db
    .select({ id: barbers.id })
    .from(barbers)
    .where(and(eq(barbers.id, barberId), eq(barbers.tenantId, auth.session.tenantId)))
    .limit(1);

  if (!barber) {
    return NextResponse.json({ error: "Barbero no encontrado" }, { status: 404 });
  }

  const body = await request.json();
  const parsed = putScheduleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Horario semanal inválido" }, { status: 400 });
  }

  for (const d of parsed.data.days) {
    if (d.isWorking && d.endTime <= d.startTime) {
      return NextResponse.json(
        { error: "La hora de cierre debe ser mayor a la hora de apertura" },
        { status: 400 },
      );
    }
  }

  const tenantId = auth.session.tenantId;

  await db.transaction(async (tx) => {
    for (const d of parsed.data.days) {
      const existing = await tx
        .select({ id: barberSchedules.id })
        .from(barberSchedules)
        .where(
          and(
            eq(barberSchedules.barberId, barberId),
            eq(barberSchedules.tenantId, tenantId),
            eq(barberSchedules.dayOfWeek, d.dayOfWeek),
          ),
        )
        .limit(1);

      if (existing.length > 0) {
        await tx
          .update(barberSchedules)
          .set({
            startTime: d.startTime,
            endTime: d.endTime,
            isWorking: d.isWorking,
          })
          .where(and(eq(barberSchedules.id, existing[0].id), eq(barberSchedules.tenantId, tenantId)));
      } else {
        await tx.insert(barberSchedules).values({
          tenantId,
          barberId,
          dayOfWeek: d.dayOfWeek,
          startTime: d.startTime,
          endTime: d.endTime,
          isWorking: d.isWorking,
        });
      }
    }
  });

  await recordAuditLog({
    tenantId,
    actorUserId: auth.session.sub,
    action: "BARBER_SCHEDULE_UPDATED",
    entityType: "barber",
    entityId: barberId,
  });

  return NextResponse.json({ ok: true });
}
