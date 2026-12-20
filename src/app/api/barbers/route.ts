import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { barbers, barberSchedules, barberServices, branches, services } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit";

const createBarberSchema = z.object({
  displayName: z.string().min(2).max(120),
  specialty: z.string().min(2).max(160),
  bio: z.string().max(400).optional(),
  commissionRate: z.number().int().min(0).max(100).default(40),
});

export async function GET() {
  const auth = await requireRole(["OWNER", "BARBER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const rows = await db
    .select()
    .from(barbers)
    .where(eq(barbers.tenantId, auth.session.tenantId));

  return NextResponse.json({ barbers: rows });
}

export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = createBarberSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de barbero inválidos" }, { status: 400 });
  }

  const tenantId = auth.session.tenantId;
  const [primaryBranch] = await db
    .select({ id: branches.id })
    .from(branches)
    .where(and(eq(branches.tenantId, tenantId), eq(branches.isPrimary, true)))
    .limit(1);

  const [created] = await db
    .insert(barbers)
    .values({
      tenantId,
      branchId: primaryBranch?.id ?? null,
      displayName: parsed.data.displayName.trim(),
      specialty: parsed.data.specialty.trim(),
      bio: parsed.data.bio?.trim() || null,
      commissionRate: parsed.data.commissionRate,
      isActive: true,
    })
    .returning();

  // Default Mon-Sat schedule + link active services
  const tenantServices = await db
    .select({ id: services.id })
    .from(services)
    .where(and(eq(services.tenantId, tenantId), eq(services.isActive, true)));

  for (let day = 0; day <= 6; day++) {
    await db.insert(barberSchedules).values({
      tenantId,
      barberId: created.id,
      dayOfWeek: day,
      startTime: "09:00",
      endTime: "20:00",
      isWorking: day !== 0,
    });
  }

  for (const svc of tenantServices) {
    await db.insert(barberServices).values({
      tenantId,
      barberId: created.id,
      serviceId: svc.id,
    });
  }

  await recordAuditLog({
    tenantId,
    actorUserId: auth.session.sub,
    action: "BARBER_CREATED",
    entityType: "barber",
    entityId: created.id,
    metadata: { displayName: created.displayName },
  });

  return NextResponse.json({ barber: created }, { status: 201 });
}
