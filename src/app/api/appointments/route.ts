import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { appointments, barbers, clients, services } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { resolveActiveBarberId } from "@/lib/auth/barber-scope";

async function handleGET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "agenda");
  if ("error" in auth) return auth.error;

  const { session } = auth;
  if (!session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const barberFilterId = session.role === "BARBER" ? await resolveActiveBarberId(session) : null;
  if (session.role === "BARBER" && !barberFilterId) {
    return NextResponse.json({ error: "Perfil de barbero no disponible" }, { status: 403 });
  }

  const rows = await db
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      status: appointments.status,
      priceCents: appointments.priceCents,
      tipCents: appointments.tipCents,
      depositCents: appointments.depositCents,
      depositStatus: appointments.depositStatus,
      reviewToken: appointments.reviewToken,
      notes: appointments.notes,
      barberId: barbers.id,
      barberName: barbers.displayName,
      clientId: clients.id,
      clientName: sql<string>`coalesce(${appointments.bookingContactName}, ${clients.fullName})`,
      clientPhone: sql<string>`coalesce(${appointments.bookingContactPhone}, ${clients.phone})`,
      clientFrequent: clients.isFrequent,
      serviceId: services.id,
      serviceName: services.name,
      durationMinutes: services.durationMinutes,
    })
    .from(appointments)
    .innerJoin(barbers, and(eq(appointments.barberId, barbers.id), eq(appointments.tenantId, barbers.tenantId)))
    .innerJoin(clients, and(eq(appointments.clientId, clients.id), eq(appointments.tenantId, clients.tenantId)))
    .innerJoin(services, and(eq(appointments.serviceId, services.id), eq(appointments.tenantId, services.tenantId)))
    .where(
      and(
        eq(appointments.tenantId, session.tenantId),
        barberFilterId ? eq(appointments.barberId, barberFilterId) : undefined,
      ),
    )
    .orderBy(desc(appointments.startsAt))
    .limit(100);

  return NextResponse.json({ appointments: rows });
}

export const GET = observeRoute("GET /api/appointments", handleGET);
