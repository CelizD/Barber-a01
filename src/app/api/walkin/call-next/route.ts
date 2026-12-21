import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { callNextWalkIn, WalkInError } from "@/modules/walkin/service";

const callSchema = z.object({
  barberId: z.string().uuid().optional().nullable(),
});

export async function POST(request: Request) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "walkin");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const parsed = callSchema.safeParse(body);
    const result = await callNextWalkIn({
      tenantId: auth.session.tenantId,
      actorUserId: auth.session.sub,
      barberId: parsed.success ? parsed.data.barberId ?? null : null,
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof WalkInError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Error llamando al siguiente turno" }, { status: 500 });
  }
}
