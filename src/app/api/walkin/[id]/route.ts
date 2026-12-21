import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { updateWalkInStatus, WalkInError } from "@/modules/walkin/service";

const patchSchema = z.object({
  status: z.enum(["WAITING", "CALLED", "IN_CHAIR", "COMPLETED", "NO_SHOW", "CANCELLED"]),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "walkin");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const { id } = await context.params;
    const body = await request.json();
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Estado inválido" }, { status: 400 });
    }

    const updated = await updateWalkInStatus({
      tenantId: auth.session.tenantId,
      entryId: id,
      status: parsed.data.status,
      actorUserId: auth.session.sub,
    });
    return NextResponse.json({ entry: updated });
  } catch (err) {
    if (err instanceof WalkInError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "Error actualizando estado" }, { status: 500 });
  }
}
