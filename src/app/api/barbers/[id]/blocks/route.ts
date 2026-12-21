import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { barbers, timeBlocks } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { resolveActiveBarberId } from "@/lib/auth/barber-scope";
import { recordAuditLog } from "@/lib/audit";

const blockSchema = z.object({
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  reason: z.string().min(2).max(180).default("Día libre / Bloqueo"),
  isAllDay: z.boolean().default(false),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole(["OWNER", "BARBER"], "blocks");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const { id: barberId } = await context.params;
  if (!z.string().uuid().safeParse(barberId).success) return NextResponse.json({ error: "Barbero no encontrado" }, { status: 404 });
  const [barber] = await db
    .select()
    .from(barbers)
    .where(and(eq(barbers.id, barberId), eq(barbers.tenantId, auth.session.tenantId)))
    .limit(1);

  if (!barber) {
    return NextResponse.json({ error: "Barbero no encontrado" }, { status: 404 });
  }
  if (auth.session.role === "BARBER" && await resolveActiveBarberId(auth.session) !== barber.id) {
    return NextResponse.json({ error: "Solo puedes bloquear tu propia agenda" }, { status: 403 });
  }

  const body = await request.json();
  const parsed = blockSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Rango de bloqueo inválido" }, { status: 400 });
  }

  const startsAt = new Date(parsed.data.startsAt);
  const endsAt = new Date(parsed.data.endsAt);
  if (endsAt <= startsAt) {
    return NextResponse.json({ error: "La hora fin debe ser mayor a la hora inicio" }, { status: 400 });
  }

  const [created] = await db
    .insert(timeBlocks)
    .values({
      tenantId: auth.session.tenantId,
      barberId,
      startsAt,
      endsAt,
      reason: parsed.data.reason,
      isAllDay: parsed.data.isAllDay,
    })
    .returning();

  await recordAuditLog({
    tenantId: auth.session.tenantId,
    actorUserId: auth.session.sub,
    action: "TIME_BLOCK_CREATED",
    entityType: "time_block",
    entityId: created.id,
    metadata: { barberId, reason: created.reason },
  });

  return NextResponse.json({ block: created }, { status: 201 });
}
