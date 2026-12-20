import { NextResponse } from "next/server";
import { z } from "zod";
import { submitReviewByToken } from "@/modules/reviews/service";

const reviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(600).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string; token: string }> },
) {
  try {
    const { token } = await context.params;
    const body = await request.json();
    const parsed = reviewSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Calificación inválida (1 a 5 estrellas)" }, { status: 400 });
    }

    const review = await submitReviewByToken({
      reviewToken: token,
      rating: parsed.data.rating,
      comment: parsed.data.comment ?? null,
    });

    return NextResponse.json({ review }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "No fue posible registrar la reseña";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
