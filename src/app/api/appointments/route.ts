import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { appointments, barbers, clients, services } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";

export async function GET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER", "SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const { session } = auth;
  if (!session.tenantId && session.role !== "SUPER_ADMIN") {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  let barberFilterId: string | null = null;
  if (session.role === "BARBER") {
    const [b] = await db
      .select({ id: barbers.id })
      .from(barbers)
      .where(eq(barbers.userId, session.sub))
      .limit(1);
    barberFilterId = b?.id ?? null;
    if (!barberFilterId) {
      return NextResponse.json({ appointments: [] });
    }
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
      clientName: clients.fullName,
      clientPhone: clients.phone,
      clientFrequent: clients.isFrequent,
      serviceName: services.name,
      durationMinutes: services.durationMinutes,
    })
    .from(appointments)
    .innerJoin(barbers, eq(appointments.barberId, barbers.id))
    .innerJoin(clients, eq(appointments.clientId, clients.id))
    .innerJoin(services, eq(appointments.serviceId, services.id))
    .where(
      and(
        session.tenantId ? eq(appointments.tenantId, session.tenantId) : undefined,
        barberFilterId ? eq(appointments.barberId, barberFilterId) : undefined,
      ),
    )
    .orderBy(desc(appointments.startsAt))
    .limit(100);

  return NextResponse.json({ appointments: rows });
}
