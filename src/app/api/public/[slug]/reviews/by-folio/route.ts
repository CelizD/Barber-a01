import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { appointments, barbers, reviews, services, tenants } from "@/db/schema";
import { getSession } from "@/lib/auth/session";
import { submitReviewByToken, ReviewError } from "@/modules/reviews/service";
import { listApprovedClientRecords } from "@/modules/client-portal/identity";
import { formatAppointmentFolio, normalizeFolioPrefix } from "@/lib/booking/folio";

const submitSchema = z.object({
  folio: z.string().min(4).max(32),
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(600).optional(),
});

async function findAppointmentByFolio(slug: string, rawFolio: string) {
  const prefix = normalizeFolioPrefix(rawFolio);
  if (!/^[a-z0-9]{8}$/.test(prefix)) return null;
  const session = await getSession();
  if (session?.role !== "CLIENT") return null;
  const approved = await listApprovedClientRecords(session);

  const [tenant] = await db
    .select({ id: tenants.id, name: tenants.name })
    .from(tenants)
    .where(and(eq(tenants.slug, slug), eq(tenants.status, "ACTIVE")))
    .limit(1);
  if (!tenant) return null;
  const approvedIds = approved.filter(row => row.tenantId === tenant.id).map(row => row.id);
  if (!approvedIds.length) return null;

  const matches = await db
    .select({
      id: appointments.id,
      tenantId: appointments.tenantId,
      barberId: appointments.barberId,
      clientId: appointments.clientId,
      startsAt: appointments.startsAt,
      status: appointments.status,
      manageToken: appointments.manageToken,
      reviewToken: appointments.reviewToken,
      barberName: barbers.displayName,
      serviceName: services.name,
    })
    .from(appointments)
    .innerJoin(barbers, and(eq(appointments.barberId, barbers.id), eq(appointments.tenantId, barbers.tenantId)))
    .innerJoin(services, and(eq(appointments.serviceId, services.id), eq(appointments.tenantId, services.tenantId)))
    .where(
      and(
        eq(appointments.tenantId, tenant.id),
        inArray(appointments.clientId, approvedIds),
        sql`lower(left(regexp_replace(${appointments.manageToken}, '[^a-zA-Z0-9]', '', 'g'), 8)) = ${prefix}`,
      ),
    )
    .limit(2);

  if (matches.length !== 1) return null;
  const row = matches[0];

  const [existingReview] = await db
    .select({ id: reviews.id, rating: reviews.rating })
    .from(reviews)
    .where(and(eq(reviews.appointmentId, row.id), eq(reviews.tenantId, tenant.id)))
    .limit(1);

  return {
    tenant,
    appointment: row,
    folio: formatAppointmentFolio(row.manageToken),
    existingReview: existingReview ?? null,
  };
}

async function handleGET(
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

async function handlePOST(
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

    const created = await submitReviewByToken({ reviewToken: found.appointment.reviewToken,
      tenantSlug: slug, rating: parsed.data.rating, comment: parsed.data.comment });

    return NextResponse.json(
      {
        review: { id: created.id, rating: created.rating, comment: created.comment },
        barberName: found.appointment.barberName,
        folio: found.folio,
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof ReviewError) return NextResponse.json({ error: err.message }, { status: err.status });

    return NextResponse.json({ error: "No fue posible guardar tu calificación." }, { status: 500 });
  }
}

export const GET = observeRoute("GET /api/public/[slug]/reviews/by-folio", handleGET);

export const POST = observeRoute("POST /api/public/[slug]/reviews/by-folio", handlePOST);
