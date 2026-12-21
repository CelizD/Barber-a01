import { NextResponse } from "next/server";
import { and, eq, ilike } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { appointments, barbers, reviews, services, tenants } from "@/db/schema";
import { formatAppointmentFolio, normalizeFolioPrefix } from "@/lib/booking/folio";

const submitSchema = z.object({
  folio: z.string().min(4).max(32),
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(600).optional(),
});

async function findAppointmentByFolio(slug: string, rawFolio: string) {
  const prefix = normalizeFolioPrefix(rawFolio);
  if (prefix.length < 4) return null;

  const [tenant] = await db
    .select({ id: tenants.id, name: tenants.name })
    .from(tenants)
    .where(and(eq(tenants.slug, slug), eq(tenants.status, "ACTIVE")))
    .limit(1);
  if (!tenant) return null;

  const [row] = await db
    .select({
      id: appointments.id,
      tenantId: appointments.tenantId,
      barberId: appointments.barberId,
      clientId: appointments.clientId,
      startsAt: appointments.startsAt,
      status: appointments.status,
      manageToken: appointments.manageToken,
      barberName: barbers.displayName,
      serviceName: services.name,
    })
    .from(appointments)
    .innerJoin(barbers, eq(appointments.barberId, barbers.id))
    .innerJoin(services, eq(appointments.serviceId, services.id))
    .where(
      and(
        eq(appointments.tenantId, tenant.id),
        ilike(appointments.manageToken, `${prefix}%`),
      ),
    )
    .limit(1);

  if (!row) return null;

  const [existingReview] = await db
    .select({ id: reviews.id, rating: reviews.rating })
    .from(reviews)
    .where(eq(reviews.appointmentId, row.id))
    .limit(1);

  return {
    tenant,
    appointment: row,
    folio: formatAppointmentFolio(row.manageToken),
    existingReview: existingReview ?? null,
  };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const rawFolio = searchParams.get("folio") ?? "";

  const found = await findAppointmentByFolio(slug, rawFolio);
  if (!found) {
    return NextResponse.json(
      { error: "No encontramos una cita con ese folio en esta barbería." },
      { status: 404 },
    );
  }

  return NextResponse.json({
    folio: found.folio,
    barberName: found.appointment.barberName,
    serviceName: found.appointment.serviceName,
    startsAt: found.appointment.startsAt.toISOString(),
    status: found.appointment.status,
    alreadyReviewed: Boolean(found.existingReview),
    existingRating: found.existingReview?.rating ?? null,
    canReview: found.appointment.status === "COMPLETED" && !found.existingReview,
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  try {
    const { slug } = await context.params;
    const body = await request.json();
    const parsed = submitSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ingresa un folio válido y selecciona de 1 a 5 estrellas." },
        { status: 400 },
      );
    }

    const found = await findAppointmentByFolio(slug, parsed.data.folio);
    if (!found) {
      return NextResponse.json(
        { error: "Folio no encontrado en esta barbería." },
        { status: 404 },
      );
    }

    if (found.appointment.status !== "COMPLETED") {
      return NextResponse.json(
        {
          error:
            "Tu cita aún no ha sido marcada como completada. Podrás calificar al terminar tu corte.",
        },
        { status: 400 },
      );
    }

    if (found.existingReview) {
      return NextResponse.json(
        { error: "Esta cita ya fue calificada anteriormente." },
        { status: 409 },
      );
    }

    const [created] = await db
      .insert(reviews)
      .values({
        tenantId: found.appointment.tenantId,
        appointmentId: found.appointment.id,
        barberId: found.appointment.barberId,
        clientId: found.appointment.clientId,
        rating: parsed.data.rating,
        comment: parsed.data.comment?.trim() || null,
        moderationStatus: "PUBLISHED",
      })
      .returning();

    return NextResponse.json(
      {
        review: created,
        barberName: found.appointment.barberName,
        folio: found.folio,
      },
      { status: 201 },
    );
  } catch (err) {
    console.error("[reviews/by-folio] error:", err);
    return NextResponse.json({ error: "No fue posible guardar tu calificación." }, { status: 500 });
  }
}
