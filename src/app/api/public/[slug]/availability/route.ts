import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { barbers, barberServices, services, tenants } from "@/db/schema";
import { getBarberAvailabilityForDate } from "@/modules/booking/availability";

async function handleGET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const barberId = searchParams.get("barberId");
  const serviceId = searchParams.get("serviceId");
  const date = searchParams.get("date");

  if (!barberId || !serviceId || !date || !z.string().uuid().safeParse(barberId).success || !z.string().uuid().safeParse(serviceId).success || !z.string().date().safeParse(date).success) {
    return NextResponse.json(
      { error: "Parámetros barberId, serviceId y date son obligatorios" },
      { status: 400 },
    );
  }

  const [tenant] = await db
    .select({ id: tenants.id, timezone: tenants.timezone })
    .from(tenants)
    .where(and(eq(tenants.slug, slug), eq(tenants.status, "ACTIVE")))
    .limit(1);

  if (!tenant) {
    return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });
  }

  const [[barber], [service], links] = await Promise.all([
    db.select({ id: barbers.id }).from(barbers)
      .where(and(eq(barbers.id, barberId), eq(barbers.tenantId, tenant.id), eq(barbers.isActive, true))).limit(1),
    db.select({ durationMinutes: services.durationMinutes }).from(services)
      .where(and(eq(services.id, serviceId), eq(services.tenantId, tenant.id), eq(services.isActive, true))).limit(1),
    db.select({ serviceId: barberServices.serviceId, duration: barberServices.customDurationMinutes }).from(barberServices)
      .where(and(eq(barberServices.barberId, barberId), eq(barberServices.tenantId, tenant.id))),
  ]);
  if (!barber) return NextResponse.json({ error: "Barbero no encontrado" }, { status: 404 });
  if (!service) return NextResponse.json({ error: "Servicio no encontrado" }, { status: 404 });

  const custom = links.find(link => link.serviceId === serviceId);
  if (links.length && !custom) return NextResponse.json({ error: "El barbero no ofrece ese servicio" }, { status: 400 });
  const durationMinutes = custom?.duration ?? service.durationMinutes;

  const slots = await getBarberAvailabilityForDate({
    tenantId: tenant.id,
    barberId,
    dateYmd: date,
    durationMinutes,
    timeZone: tenant.timezone || "America/Mexico_City",
  });

  return NextResponse.json({ date, durationMinutes, slots });
}

export const GET = observeRoute("GET /api/public/[slug]/availability", handleGET);
