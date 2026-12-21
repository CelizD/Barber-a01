import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import {
  listTenantWaitlist,
  updateWaitlistStatus,
  WaitlistError,
} from "@/modules/waitlist/service";

const patchSchema = z.object({
  entryId: z.string().uuid(),
  status: z.enum(["WAITING", "NOTIFIED", "BOOKED", "CANCELLED"]),
});

export async function GET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "waitlist");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const entries = await listTenantWaitlist(auth.session.tenantId);
  return NextResponse.json({ entries });
}

export async function PATCH(request: Request) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "waitlist");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json();
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Estado inválido" }, { status: 400 });
    }

    const entry = await updateWaitlistStatus({
      tenantId: auth.session.tenantId,
      entryId: parsed.data.entryId,
      status: parsed.data.status,
      actorUserId: auth.session.sub,
    });
    return NextResponse.json({ entry });
  } catch (err) {
    if (err instanceof WaitlistError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "Error actualizando lista de espera" }, { status: 500 });
  }
}
