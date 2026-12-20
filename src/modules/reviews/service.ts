import { and, desc, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  barbers,
  clients,
  reviews,
  type ModerationStatus,
} from "@/db/schema";
import { recordAuditLog } from "@/lib/audit";

export type RankingPeriod = "week" | "month" | "all";
export type RankingSortBy = "rating" | "services" | "revenue" | "tips";

export interface BarberRankingRow {
  barberId: string;
  displayName: string;
  specialty: string;
  avatarUrl: string | null;
  averageRating: number;
  reviewsCount: number;
  servicesCount: number;
  revenueCents: number;
  tipsCents: number;
}

function getPeriodStart(period: RankingPeriod): Date | null {
  if (period === "all") return null;
  const now = new Date();
  const days = period === "week" ? 7 : 30;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

export async function getBarberRankings(params: {
  tenantId: string;
  period?: RankingPeriod;
  sortBy?: RankingSortBy;
}): Promise<BarberRankingRow[]> {
  const period = params.period ?? "all";
  const sortBy = params.sortBy ?? "rating";
  const since = getPeriodStart(period);

  const activeBarbers = await db
    .select()
    .from(barbers)
    .where(and(eq(barbers.tenantId, params.tenantId), eq(barbers.isActive, true)));

  const completedAppts = await db
    .select({
      barberId: appointments.barberId,
      priceCents: appointments.priceCents,
      tipCents: appointments.tipCents,
    })
    .from(appointments)
    .where(
      and(
        eq(appointments.tenantId, params.tenantId),
        eq(appointments.status, "COMPLETED"),
        since ? gte(appointments.startsAt, since) : undefined,
      ),
    );

  const publishedReviews = await db
    .select({
      barberId: reviews.barberId,
      rating: reviews.rating,
    })
    .from(reviews)
    .where(
      and(
        eq(reviews.tenantId, params.tenantId),
        eq(reviews.moderationStatus, "PUBLISHED"),
        since ? gte(reviews.createdAt, since) : undefined,
      ),
    );

  const rows: BarberRankingRow[] = activeBarbers.map((barber) => {
    const barberAppts = completedAppts.filter((a) => a.barberId === barber.id);
    const barberRevs = publishedReviews.filter((r) => r.barberId === barber.id);
    const reviewsCount = barberRevs.length;
    const averageRating =
      reviewsCount > 0
        ? Number((barberRevs.reduce((acc, r) => acc + r.rating, 0) / reviewsCount).toFixed(2))
        : 0;
    const servicesCount = barberAppts.length;
    const revenueCents = barberAppts.reduce((acc, a) => acc + a.priceCents, 0);
    const tipsCents = barberAppts.reduce((acc, a) => acc + a.tipCents, 0);

    return {
      barberId: barber.id,
      displayName: barber.displayName,
      specialty: barber.specialty,
      avatarUrl: barber.avatarUrl,
      averageRating,
      reviewsCount,
      servicesCount,
      revenueCents,
      tipsCents,
    };
  });

  rows.sort((a, b) => {
    switch (sortBy) {
      case "services":
        return b.servicesCount - a.servicesCount || b.averageRating - a.averageRating;
      case "revenue":
        return b.revenueCents - a.revenueCents || b.averageRating - a.averageRating;
      case "tips":
        return b.tipsCents - a.tipsCents || b.averageRating - a.averageRating;
      case "rating":
      default:
        return b.averageRating - a.averageRating || b.reviewsCount - a.reviewsCount;
    }
  });

  return rows;
}

export async function submitReviewByToken(params: {
  reviewToken: string;
  rating: number;
  comment?: string | null;
}) {
  if (params.rating < 1 || params.rating > 5 || !Number.isInteger(params.rating)) {
    throw new Error("La calificación debe ser un entero entre 1 y 5");
  }

  const [appt] = await db
    .select()
    .from(appointments)
    .where(eq(appointments.reviewToken, params.reviewToken))
    .limit(1);

  if (!appt) {
    throw new Error("Enlace de calificación inválido");
  }
  if (appt.status !== "COMPLETED") {
    throw new Error("Solo puedes calificar citas completadas");
  }

  const existing = await db
    .select({ id: reviews.id })
    .from(reviews)
    .where(eq(reviews.appointmentId, appt.id))
    .limit(1);

  if (existing.length > 0) {
    throw new Error("Esta cita ya fue calificada");
  }

  const [created] = await db
    .insert(reviews)
    .values({
      tenantId: appt.tenantId,
      appointmentId: appt.id,
      barberId: appt.barberId,
      clientId: appt.clientId,
      rating: params.rating,
      comment: params.comment?.trim() || null,
      moderationStatus: "PUBLISHED",
    })
    .returning();

  return created;
}

export async function moderateReview(params: {
  tenantId: string;
  reviewId: string;
  status: ModerationStatus;
  moderatorUserId: string;
}) {
  const [updated] = await db
    .update(reviews)
    .set({
      moderationStatus: params.status,
      moderatedBy: params.moderatorUserId,
      moderatedAt: new Date(),
    })
    .where(and(eq(reviews.id, params.reviewId), eq(reviews.tenantId, params.tenantId)))
    .returning();

  if (!updated) {
    throw new Error("Reseña no encontrada");
  }

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.moderatorUserId,
    action: "REVIEW_MODERATED",
    entityType: "review",
    entityId: updated.id,
    metadata: { moderationStatus: params.status },
  });

  return updated;
}

export async function listTenantReviews(tenantId: string) {
  return db
    .select({
      id: reviews.id,
      rating: reviews.rating,
      comment: reviews.comment,
      moderationStatus: reviews.moderationStatus,
      createdAt: reviews.createdAt,
      barberName: barbers.displayName,
      clientName: clients.fullName,
    })
    .from(reviews)
    .innerJoin(barbers, eq(reviews.barberId, barbers.id))
    .innerJoin(clients, eq(reviews.clientId, clients.id))
    .where(eq(reviews.tenantId, tenantId))
    .orderBy(desc(reviews.createdAt))
    .limit(50);
}
