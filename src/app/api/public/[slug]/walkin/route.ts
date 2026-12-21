import { NextResponse } from "next/server";
import { limitPublicMutation } from "@/lib/security/public-rate-limit";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { tenants } from "@/db/schema";
import {
  getTenantWalkInQueue,
  joinWalkInQueue,
  maskClientName,
  WalkInError,
} from "@/modules/walkin/service";

const joinSchema = z.object({
  clientName: z.string().min(2).max(140),
  clientPhone: z.string().min(8).max(32),
  serviceId: z.string().uuid(),
  preferredBarberId: z.string().uuid().optional().nullable(),
  notes: z.string().max(300).optional(),
});

export async function GET(
  _request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const [tenant] = await db
    .select()
    .from(tenants)
    .where(and(eq(tenants.slug, slug), eq(tenants.status, "ACTIVE")))
    .limit(1);

  if (!tenant) {
    return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });
  }

  const queue = await getTenantWalkInQueue(tenant.id);
  return NextResponse.json({
    waitingCount: queue.waitingCount,
    estimatedNextWaitMinutes: queue.estimatedNextWaitMinutes,
    entries: queue.entries.map((e) => ({
      id: e.id,
      ticketCode: e.ticketCode,
      displayName: maskClientName(e.clientName),
      serviceName: e.serviceName,
      assignedBarberName: e.assignedBarberName,
      status: e.status,
      estimatedWaitMinutes: e.estimatedWaitMinutes,
    })),
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  try {
    const limited = await limitPublicMutation(request, "walkin", 30);
    if (limited) return limited;
    const { slug } = await context.params;
    const body = await request.json();
    const parsed = joinSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Datos incompletos para ingresar a la fila" }, { status: 400 });
    }

    const result = await joinWalkInQueue({
      tenantSlug: slug,
      ...parsed.data,
    });

    return NextResponse.json(
      {
        ticketCode: result.entry.ticketCode,
        estimatedWaitMinutes: result.entry.estimatedWaitMinutes,
        positionInQueue: result.positionInQueue,
        serviceName: result.serviceName,
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof WalkInError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: "No fue posible registrarte en la fila" }, { status: 500 });
  }
}
