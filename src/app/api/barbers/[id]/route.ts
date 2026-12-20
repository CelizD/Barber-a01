import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { barbers } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit";

const patchBarberSchema = z.object({
  displayName: z.string().min(2).max(120).optional(),
  specialty: z.string().min(2).max(160).optional(),
  bio: z.string().max(400).optional().nullable(),
  avatarUrl: z.string().max(400_000).optional().nullable(),
  commissionRate: z.number().int().min(0).max(100).optional(),
  isActive: z.boolean().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const { id } = await context.params;
  const body = await request.json();
  const parsed = patchBarberSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de barbero inválidos" }, { status: 400 });
  }

  const [updated] = await db
    .update(barbers)
    .set(parsed.data)
    .where(and(eq(barbers.id, id), eq(barbers.tenantId, auth.session.tenantId)))
    .returning();

  if (!updated) {
    return NextResponse.json({ error: "Barbero no encontrado" }, { status: 404 });
  }

  await recordAuditLog({
    tenantId: auth.session.tenantId,
    actorUserId: auth.session.sub,
    action: "BARBER_UPDATED",
    entityType: "barber",
    entityId: updated.id,
    metadata: {
      isActive: updated.isActive,
      commissionRate: updated.commissionRate,
      hasAvatar: Boolean(updated.avatarUrl),
    },
  });

  return NextResponse.json({ barber: updated });
}
