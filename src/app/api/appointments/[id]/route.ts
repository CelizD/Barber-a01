import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { resolveActiveBarberId } from "@/lib/auth/barber-scope";
import { BookingValidationError, updateAppointmentStatus } from "@/modules/booking/service";

const patchSchema = z.object({
  status: z.enum(["PENDING", "CONFIRMED", "IN_PROGRESS", "COMPLETED", "CANCELLED", "NO_SHOW"]),
  tipCents: z.number().int().min(0).optional(),
});

async function handlePATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "agenda");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const barberId = auth.session.role === "BARBER" ? await resolveActiveBarberId(auth.session) : null;
  if (auth.session.role === "BARBER" && !barberId) {
    return NextResponse.json({ error: "Perfil de barbero no disponible" }, { status: 403 });
  }

  try {
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Cita no encontrada" }, { status: 404 });
    const body = await request.json();
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Estado inválido" }, { status: 400 });
    }

    if (parsed.data.status === "CANCELLED" && auth.session.impersonatedByAdminId) {
      return NextResponse.json({ error: "Cancelación no permitida durante suplantación" }, { status: 403 });
    }
    const updated = await updateAppointmentStatus({
      tenantId: auth.session.tenantId,
      appointmentId: id,
      barberId: barberId ?? undefined,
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

export const PATCH = observeRoute("PATCH /api/appointments/[id]", handlePATCH);
