import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, clients } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";

const patchClientSchema = z.object({
  id: z.string().uuid(),
  notes: z.string().max(1000).optional(),
  preferences: z.string().max(1000).optional(),
});

export async function GET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "clients");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const rows = await db
    .select()
    .from(clients)
    .where(eq(clients.tenantId, auth.session.tenantId))
    .orderBy(desc(clients.visitsCount), desc(clients.createdAt))
    .limit(200);

  return NextResponse.json({ clients: rows });
}

export async function PATCH(request: Request) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "clients");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = patchClientSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  }

  const updated = await db.transaction(async tx => {
  const [client] = await tx
    .update(clients)
    .set({
      notes: parsed.data.notes ?? undefined,
      preferences: parsed.data.preferences ?? undefined,
      updatedAt: new Date(),
    })
    .where(and(eq(clients.id, parsed.data.id), eq(clients.tenantId, auth.session.tenantId!)))
    .returning();

  if (client) await tx.insert(auditLogs).values({ tenantId: auth.session.tenantId, actorUserId: auth.session.sub, action: "CLIENT_NOTES_UPDATED", entityType: "client", entityId: client.id, metadataJson: { fields: Object.keys(parsed.data).filter(key => key !== "id") } });
  return client;
  });
  if (!updated) {
    return NextResponse.json({ error: "Cliente no encontrado" }, { status: 404 });
  }

  return NextResponse.json({ client: updated });
}
