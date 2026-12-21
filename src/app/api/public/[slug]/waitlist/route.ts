import { NextResponse } from "next/server";
import { limitPublicMutation } from "@/lib/security/public-rate-limit";
import { z } from "zod";
import { joinWaitlist, WaitlistError } from "@/modules/waitlist/service";

const joinSchema = z.object({
  serviceId: z.string().uuid(),
  barberId: z.string().uuid().optional().nullable(),
  desiredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  preferredTimeWindow: z.enum(["ANY", "MORNING", "AFTERNOON", "EVENING"]).default("ANY"),
  clientName: z.string().min(2).max(140),
  clientPhone: z.string().min(8).max(32),
  clientEmail: z.string().email().optional().or(z.literal("")),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  try {
    const limited = await limitPublicMutation(request, "waitlist", 30);
    if (limited) return limited;
    const { slug } = await context.params;
    const body = await request.json();
    const parsed = joinSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Completa los datos para anotarte en la lista de espera" },
        { status: 400 },
      );
    }

    const entry = await joinWaitlist({
      tenantSlug: slug,
      serviceId: parsed.data.serviceId,
      barberId: parsed.data.barberId ?? null,
      desiredDate: parsed.data.desiredDate,
      preferredTimeWindow: parsed.data.preferredTimeWindow,
      clientName: parsed.data.clientName,
      clientPhone: parsed.data.clientPhone,
      clientEmail: parsed.data.clientEmail || null,
    });

    return NextResponse.json({ entry }, { status: 201 });
  } catch (err) {
    if (err instanceof WaitlistError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: "No fue posible registrarte en la lista de espera" },
      { status: 500 },
    );
  }
}
