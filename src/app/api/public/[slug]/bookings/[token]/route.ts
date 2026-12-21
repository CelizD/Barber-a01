import { NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { appointments, barbers, clients, services, tenants } from "@/db/schema";
import {
  BookingConflictError,
  BookingValidationError,
  cancelBookingByToken,
  rescheduleBookingByToken,
} from "@/modules/booking/service";

const patchSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("reschedule"), newStartsAtIso: z.string().datetime() }),
]);

export async function GET(
  _request: Request,
  context: { params: Promise<{ slug: string; token: string }> },
) {
  const { token,slug } = await context.params;
  const rows = await db
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      status: appointments.status,
      priceCents: appointments.priceCents,
      depositCents: appointments.depositCents,
      depositStatus: appointments.depositStatus,
      barberId: appointments.barberId,
      serviceId: appointments.serviceId,
      barberName: barbers.displayName,
      serviceName: services.name,
      clientName: sql<string>`coalesce(${appointments.bookingContactName}, ${clients.fullName})`,
    })
    .from(appointments)
    .innerJoin(tenants,eq(appointments.tenantId,tenants.id))
    .innerJoin(barbers, and(eq(appointments.barberId, barbers.id), eq(appointments.tenantId, barbers.tenantId)))
    .innerJoin(services, and(eq(appointments.serviceId, services.id), eq(appointments.tenantId, services.tenantId)))
    .innerJoin(clients, and(eq(appointments.clientId, clients.id), eq(appointments.tenantId, clients.tenantId)))
    .where(and(eq(appointments.manageToken,token),eq(tenants.slug,slug)))
    .limit(1);

  if (rows.length === 0) {
    return NextResponse.json({ error: "Cita no encontrada" }, { status: 404 });
  }
  return NextResponse.json({ booking: rows[0] });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ slug: string; token: string }> },
) {
  try {
    const { token,slug } = await context.params;
    const body = await request.json();
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Acción inválida" }, { status: 400 });
    }

    if (parsed.data.action === "cancel") {
      const updated = await cancelBookingByToken(token,slug);
      return NextResponse.json({ booking: { id: updated.id, status: updated.status, startsAt: updated.startsAt, endsAt: updated.endsAt } });
    }

    const updated = await rescheduleBookingByToken({
      manageToken: token,
      tenantSlug:slug,
      newStartsAtIso: parsed.data.newStartsAtIso,
    });
    return NextResponse.json({ booking: { id: updated.id, status: updated.status, startsAt: updated.startsAt, endsAt: updated.endsAt } });
  } catch (err) {
    if (err instanceof BookingConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof BookingValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Error actualizando la cita" }, { status: 500 });
  }
}
