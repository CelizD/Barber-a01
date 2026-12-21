import { NextResponse } from "next/server";
import { limitPublicMutation } from "@/lib/security/public-rate-limit";
import { z } from "zod";
import { ReviewError, submitReviewByToken } from "@/modules/reviews/service";

const reviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(600).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string; token: string }> },
) {
  try {
    const limited = await limitPublicMutation(request, "review", 30);
    if (limited) return limited;
    const { token, slug } = await context.params;
    const body = await request.json();
    const parsed = reviewSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Calificación inválida (1 a 5 estrellas)" }, { status: 400 });
    }

    const review = await submitReviewByToken({
      reviewToken: token,
      tenantSlug: slug,
      rating: parsed.data.rating,
      comment: parsed.data.comment ?? null,
    });

    return NextResponse.json({ review: { id: review.id, rating: review.rating, comment: review.comment } }, { status: 201 });
  } catch (err) {
    if (err instanceof ReviewError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: "No fue posible registrar la reseña" }, { status: 500 });
  }
}
