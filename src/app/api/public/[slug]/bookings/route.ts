import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { limitPublicMutation } from "@/lib/security/public-rate-limit";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { clients, users } from "@/db/schema";
import { normalizePhone } from "@/lib/format";
import { getSession } from "@/lib/auth/session";
import {
  buildPublicBookingUrl,
  formatAppointmentFolio,
  generateBookingQrDataUrl,
} from "@/lib/booking/folio";
import { createClientNotification } from "@/modules/client-portal/service";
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
  clientEmail: z.string().email().max(180).optional().or(z.literal("")),
  voucherCode: z.string().max(32).optional().or(z.literal("")),
  notes: z.string().max(400).optional(),
});

async function handlePOST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  try {
    const limited = await limitPublicMutation(request, "booking", 30);
    if (limited) return limited;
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

    const folio = formatAppointmentFolio(result.appointment.manageToken);
    const publicBookingUrl = buildPublicBookingUrl(slug, result.appointment.manageToken);
    const qrDataUrl = await generateBookingQrDataUrl(publicBookingUrl);

    // If the user is signed in as CLIENT, link the client record and emit a booking notification
    const session = await getSession();
    if (session?.role === "CLIENT") {
      // A matching phone/email in a legacy CRM record is not proof of ownership.
      // Never link historical records automatically.
      const ownContact = parsed.data.clientEmail?.trim().toLowerCase() === session.email.trim().toLowerCase();
      if (ownContact) {
        await db.update(users).set({ phone: normalizePhone(parsed.data.clientPhone) })
          .where(and(eq(users.id, session.sub), eq(users.role, "CLIENT"), isNull(users.phone))).catch(() => undefined);
      }
      if (ownContact && !result.recognizedReturningClient && !result.client.userId) {
        await db
          .update(clients)
          .set({ userId: session.sub })
          .where(and(eq(clients.id, result.client.id), eq(clients.tenantId, result.tenant.id), isNull(clients.userId))).catch(() => undefined);
      }
      await createClientNotification({
        userId: session.sub,
        tenantId: result.tenant.id,
        title: `${result.appointment.status === "PENDING" ? "Cita pendiente" : "Cita confirmada"} · Folio ${folio}`,
        body: `${result.service.name} con ${result.barber.displayName} en ${result.tenant.name}. Guarda tu QR para presentarlo al llegar.`,
        category: "BOOKING",
        actionUrl: `/b/${slug}/booking/${result.appointment.manageToken}`,
      }).catch(() => {});
    }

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
          reviewToken: result.appointment.reviewToken,
          folio,
        },
        folio,
        qrDataUrl,
        barberName: result.barber.displayName,
        serviceName: result.service.name,
        // Do not disclose whether a submitted phone is already in the CRM.
        manageUrl: `/b/${slug}/booking/${result.appointment.manageToken}`,
        reviewUrl: `/b/${slug}/review/${result.appointment.reviewToken}`,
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

    return NextResponse.json({ error: "No fue posible crear la reserva" }, { status: 500 });
  }
}

export const POST = observeRoute("POST /api/public/[slug]/bookings", handlePOST);
