import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { BookingValidationError, updateAppointmentStatus } from "@/modules/booking/service";

const patchSchema = z.object({
  status: z.enum(["PENDING", "CONFIRMED", "IN_PROGRESS", "COMPLETED", "CANCELLED", "NO_SHOW"]),
  tipCents: z.number().int().min(0).optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const { id } = await context.params;
    const body = await request.json();
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Estado inválido" }, { status: 400 });
    }

    const updated = await updateAppointmentStatus({
      tenantId: auth.session.tenantId,
      appointmentId: id,
      status: parsed.data.status,
      tipCents: parsed.data.tipCents,
      actorUserId: auth.session.sub,
    });

    return NextResponse.json({ appointment: updated });
  } catch (err) {
    if (err instanceof BookingValidationError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "No fue posible actualizar la cita" }, { status: 500 });
  }
}
