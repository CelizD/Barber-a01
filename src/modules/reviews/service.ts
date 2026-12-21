import { and, desc, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  barbers,
  clients,
  reviews,
  tenants,
  services,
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

export class ReviewError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export async function submitReviewByToken(params: {
  reviewToken: string;
  tenantSlug: string;
  rating: number;
  comment?: string | null;
}) {
  if (params.rating < 1 || params.rating > 5 || !Number.isInteger(params.rating)) {
    throw new ReviewError("La calificación debe ser un entero entre 1 y 5");
  }
  return db.transaction(async tx => {
    const [appt] = await tx.select({ appointment: appointments }).from(appointments)
      .innerJoin(tenants, and(eq(tenants.id, appointments.tenantId), eq(tenants.status, "ACTIVE")))
      .innerJoin(barbers, and(eq(barbers.id, appointments.barberId), eq(barbers.tenantId, appointments.tenantId)))
      .innerJoin(clients, and(eq(clients.id, appointments.clientId), eq(clients.tenantId, appointments.tenantId)))
      .innerJoin(services, and(eq(services.id, appointments.serviceId), eq(services.tenantId, appointments.tenantId)))
      .where(and(eq(appointments.reviewToken, params.reviewToken), eq(tenants.slug, params.tenantSlug)))
      .limit(1).for("update", { of: appointments });
    if (!appt) throw new ReviewError("Enlace de calificación inválido", 404);
    if (appt.appointment.status !== "COMPLETED") throw new ReviewError("Solo puedes calificar citas completadas");
    const a = appt.appointment;
    const [created] = await tx.insert(reviews).values({
      tenantId: a.tenantId, appointmentId: a.id, barberId: a.barberId, clientId: a.clientId,
      rating: params.rating, comment: params.comment?.trim() || null, moderationStatus: "PUBLISHED",
    }).onConflictDoNothing({ target: reviews.appointmentId }).returning();
    if (!created) throw new ReviewError("Esta cita ya fue calificada", 409);
    return created;
  });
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
    .innerJoin(barbers, and(eq(reviews.barberId, barbers.id), eq(reviews.tenantId, barbers.tenantId)))
    .innerJoin(clients, and(eq(reviews.clientId, clients.id), eq(reviews.tenantId, clients.tenantId)))
    .where(eq(reviews.tenantId, tenantId))
    .orderBy(desc(reviews.createdAt))
    .limit(50);
}
