import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, pool } from "@/db";
import { appointments, barbers, reviews, services, tenants, users } from "@/db/schema";
import {
  BookingConflictError,
  createPublicBooking,
  updateAppointmentStatus,
} from "@/modules/booking/service";
import { getBarberRankings, moderateReview, submitReviewByToken } from "@/modules/reviews/service";

describe("PostgreSQL Booking, Anti-Double-Booking, CRM & Ranking Integration", () => {
  const createdAppointmentIds: string[] = [];

  afterAll(async () => {
    for (const id of createdAppointmentIds) {
      await db.delete(reviews).where(eq(reviews.appointmentId, id));
      await db.delete(appointments).where(eq(appointments.id, id));
    }
    await pool.end();
  });

  it("prevents concurrent double-booking for the same barber and time slot", async () => {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    const [barber] = await db
      .select()
      .from(barbers)
      .where(eq(barbers.tenantId, tenant.id))
      .limit(1);
    const [service] = await db
      .select()
      .from(services)
      .where(eq(services.tenantId, tenant.id))
      .limit(1);

    // Pick a far-future Tuesday 17:00 UTC (11:00 AM Mexico City) slot to avoid colliding with seed data
    const slotIso = "2027-07-06T17:00:00.000Z";

    const [first, second] = await Promise.allSettled([
      createPublicBooking({
        tenantSlug: tenant.slug,
        barberId: barber.id,
        serviceId: service.id,
        startsAtIso: slotIso,
        clientName: "Carlos Mendoza",
        clientPhone: "+525511223344",
        clientEmail: "cliente@vorantheus.com",
      }),
      createPublicBooking({
        tenantSlug: tenant.slug,
        barberId: barber.id,
        serviceId: service.id,
        startsAtIso: slotIso,
        clientName: "Cliente Concurrente",
        clientPhone: "+525599887766",
      }),
    ]);

    const fulfilled = [first, second].filter((r) => r.status === "fulfilled");
    const rejected = [first, second].filter((r) => r.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    if (fulfilled[0].status === "fulfilled") {
      createdAppointmentIds.push(fulfilled[0].value.appointment.id);
    }
    if (rejected[0].status === "rejected") {
      expect(rejected[0].reason).toBeInstanceOf(BookingConflictError);
    }
  });

  it("recognizes returning clients, updates rankings after review, and respects owner moderation", async () => {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    const [owner] = await db
      .select()
      .from(users)
      .where(and(eq(users.tenantId, tenant.id), eq(users.role, "OWNER")))
      .limit(1);
    const [barber] = await db
      .select()
      .from(barbers)
      .where(eq(barbers.tenantId, tenant.id))
      .limit(1);
    const [service] = await db
      .select()
      .from(services)
      .where(eq(services.tenantId, tenant.id))
      .limit(1);

    const booking = await createPublicBooking({
      tenantSlug: tenant.slug,
      barberId: barber.id,
      serviceId: service.id,
      startsAtIso: "2027-07-07T15:00:00.000Z",
      clientName: "Carlos Mendoza",
      clientPhone: "+525511223344",
      clientEmail: "cliente@vorantheus.com",
    });
    createdAppointmentIds.push(booking.appointment.id);

    // Seed already contains Carlos Mendoza (+525511223344)
    expect(booking.recognizedReturningClient).toBe(true);

    // Complete appointment with tip
    await updateAppointmentStatus({
      tenantId: tenant.id,
      appointmentId: booking.appointment.id,
      status: "COMPLETED",
      tipCents: 10000,
      actorUserId: owner.id,
    });

    // Submit 5-star review
    const review = await submitReviewByToken({
      reviewToken: booking.appointment.reviewToken,
      tenantSlug: tenant.slug,
      rating: 5,
      comment: "Servicio impecable en prueba de integración.",
    });

    const rankingsBefore = await getBarberRankings({
      tenantId: tenant.id,
      period: "all",
      sortBy: "rating",
    });
    const countBefore =
      rankingsBefore.find((r) => r.barberId === barber.id)?.reviewsCount ?? 0;

    // Owner hides the review -> must decrease published review count
    await moderateReview({
      tenantId: tenant.id,
      reviewId: review.id,
      status: "HIDDEN",
      moderatorUserId: owner.id,
    });

    const rankingsAfter = await getBarberRankings({
      tenantId: tenant.id,
      period: "all",
      sortBy: "rating",
    });
    const countAfter =
      rankingsAfter.find((r) => r.barberId === barber.id)?.reviewsCount ?? 0;

    expect(countAfter).toBe(countBefore - 1);
  });
});
