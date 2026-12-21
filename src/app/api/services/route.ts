import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { barbers, barberServices, services } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit";

const createServiceSchema = z.object({
  name: z.string().min(2).max(140),
  description: z.string().max(400).optional(),
  category: z.string().min(2).max(60).default("Cortes"),
  durationMinutes: z.number().int().min(10).max(240),
  priceCents: z.number().int().min(0),
});

const patchServiceSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(2).max(140).optional(),
  description: z.string().max(400).optional().nullable(),
  category: z.string().min(2).max(60).optional(),
  durationMinutes: z.number().int().min(10).max(240).optional(),
  priceCents: z.number().int().min(0).optional(),
  isActive: z.boolean().optional(),
});

export async function GET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "directory");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const list = await db
    .select()
    .from(services)
    .where(eq(services.tenantId, auth.session.tenantId))
    .orderBy(asc(services.category), asc(services.name));

  return NextResponse.json({ services: list });
}

export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = createServiceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de servicio inválidos" }, { status: 400 });
  }

  const tenantId = auth.session.tenantId;

  const [created] = await db
    .insert(services)
    .values({
      tenantId,
      name: parsed.data.name.trim(),
      description: parsed.data.description?.trim() || null,
      category: parsed.data.category.trim(),
      durationMinutes: parsed.data.durationMinutes,
      priceCents: parsed.data.priceCents,
      isActive: true,
    })
    .returning();

  // Auto-assign new service to active barbers of the tenant
  const activeBarbers = await db
    .select({ id: barbers.id })
    .from(barbers)
    .where(and(eq(barbers.tenantId, tenantId), eq(barbers.isActive, true)));

  for (const b of activeBarbers) {
    await db
      .insert(barberServices)
      .values({ tenantId, barberId: b.id, serviceId: created.id })
      .onConflictDoNothing();
  }

  await recordAuditLog({
    tenantId,
    actorUserId: auth.session.sub,
    action: "SERVICE_CREATED",
    entityType: "service",
    entityId: created.id,
    metadata: { name: created.name, priceCents: created.priceCents },
  });

  return NextResponse.json({ service: created }, { status: 201 });
}

export async function PATCH(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = patchServiceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de actualización inválidos" }, { status: 400 });
  }

  const { id, ...updates } = parsed.data;
  const [updated] = await db
    .update(services)
    .set(updates)
    .where(and(eq(services.id, id), eq(services.tenantId, auth.session.tenantId)))
    .returning();

  if (!updated) {
    return NextResponse.json({ error: "Servicio no encontrado" }, { status: 404 });
  }

  await recordAuditLog({
    tenantId: auth.session.tenantId,
    actorUserId: auth.session.sub,
    action: "SERVICE_UPDATED",
    entityType: "service",
    entityId: updated.id,
    metadata: updates,
  });

  return NextResponse.json({ service: updated });
}
