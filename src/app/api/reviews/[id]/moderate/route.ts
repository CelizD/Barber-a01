import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { moderateReview } from "@/modules/reviews/service";

const moderateSchema = z.object({
  status: z.enum(["PUBLISHED", "HIDDEN", "FLAGGED"]),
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
  const parsed = moderateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Estado de moderación inválido" }, { status: 400 });
  }

  try {
    const updated = await moderateReview({
      tenantId: auth.session.tenantId,
      reviewId: id,
      status: parsed.data.status,
      moderatorUserId: auth.session.sub,
    });
    return NextResponse.json({ review: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error moderando reseña";
    return NextResponse.json({ error: message }, { status: 404 });
  }
}
