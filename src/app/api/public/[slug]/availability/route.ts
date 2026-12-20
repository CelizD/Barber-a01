import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { barberServices, services, tenants } from "@/db/schema";
import { getBarberAvailabilityForDate } from "@/modules/booking/availability";

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const barberId = searchParams.get("barberId");
  const serviceId = searchParams.get("serviceId");
  const date = searchParams.get("date");

  if (!barberId || !serviceId || !date) {
    return NextResponse.json(
      { error: "Parámetros barberId, serviceId y date son obligatorios" },
      { status: 400 },
    );
  }

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(and(eq(tenants.slug, slug), eq(tenants.status, "ACTIVE")))
    .limit(1);

  if (!tenant) {
    return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });
  }

  const [service] = await db
    .select()
    .from(services)
    .where(and(eq(services.id, serviceId), eq(services.tenantId, tenant.id)))
    .limit(1);

  if (!service) {
    return NextResponse.json({ error: "Servicio no encontrado" }, { status: 404 });
  }

  const [custom] = await db
    .select()
    .from(barberServices)
    .where(and(eq(barberServices.barberId, barberId), eq(barberServices.serviceId, serviceId)))
    .limit(1);

  const durationMinutes = custom?.customDurationMinutes ?? service.durationMinutes;

  const slots = await getBarberAvailabilityForDate({
    tenantId: tenant.id,
    barberId,
    dateYmd: date,
    durationMinutes,
  });

  return NextResponse.json({ date, durationMinutes, slots });
}
