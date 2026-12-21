import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { consumeMembershipCredit, MembershipError } from "@/modules/memberships/service";

const consumeSchema = z.object({
  appointmentId: z.string().uuid().optional().nullable(),
  notes: z.string().max(200).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "memberships");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));
    const parsed = consumeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Solicitud inválida" }, { status: 400 });
    }

    const updated = await consumeMembershipCredit({
      tenantId: auth.session.tenantId,
      membershipId: id,
      appointmentId: parsed.data.appointmentId ?? null,
      notes: parsed.data.notes ?? null,
      actorUserId: auth.session.sub,
    });

    return NextResponse.json({ membership: updated });
  } catch (err) {
    if (err instanceof MembershipError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Error registrando uso" }, { status: 500 });
  }
}
