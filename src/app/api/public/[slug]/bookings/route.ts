import { NextResponse } from "next/server";
import { z } from "zod";
import {
  BookingConflictError,
  BookingValidationError,
  createPublicBooking,
} from "@/modules/booking/service";
import { GiftCardError } from "@/modules/giftcards/service";

const bookingSchema = z.object({
  barberId: z.string().uuid(),
  serviceId: z.string().uuid(),
  startsAtIso: z.string().datetime(),
  clientName: z.string().min(2).max(140),
  clientPhone: z.string().min(8).max(32),
  clientEmail: z.string().email().optional().or(z.literal("")),
  voucherCode: z.string().max(32).optional().or(z.literal("")),
  notes: z.string().max(400).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  try {
    const { slug } = await context.params;
    const body = await request.json();
    const parsed = bookingSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Datos de reserva incompletos o inválidos", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const result = await createPublicBooking({
      tenantSlug: slug,
      barberId: parsed.data.barberId,
      serviceId: parsed.data.serviceId,
      startsAtIso: parsed.data.startsAtIso,
      clientName: parsed.data.clientName,
      clientPhone: parsed.data.clientPhone,
      clientEmail: parsed.data.clientEmail || null,
      voucherCode: parsed.data.voucherCode || null,
      notes: parsed.data.notes || null,
    });

    return NextResponse.json(
      {
        appointment: {
          id: result.appointment.id,
          startsAt: result.appointment.startsAt,
          endsAt: result.appointment.endsAt,
          status: result.appointment.status,
          priceCents: result.appointment.priceCents,
          depositCents: result.appointment.depositCents,
          depositStatus: result.appointment.depositStatus,
          manageToken: result.appointment.manageToken,
        },
        barberName: result.barber.displayName,
        serviceName: result.service.name,
        recognizedReturningClient: result.recognizedReturningClient,
        manageUrl: `/b/${slug}/booking/${result.appointment.manageToken}`,
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof BookingConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof BookingValidationError || err instanceof GiftCardError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("[public/bookings] error:", err);
    return NextResponse.json({ error: "No fue posible crear la reserva" }, { status: 500 });
  }
}
