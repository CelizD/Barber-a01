import { redirect } from "next/navigation";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  barbers,
  clients,
  loyaltyTransactions,
  offPeakPromotions,
  reviews,
  services,
  tenants,
} from "@/db/schema";
import { getSession } from "@/lib/auth/session";
import { isClientEmailVerified, listApprovedClientRecords } from "@/modules/client-portal/identity";
import { ClientIdentityPanel } from "@/components/dashboard/ClientIdentityPanel";
import {
  buildPublicBookingUrl,
  formatAppointmentFolio,
  generateBookingQrDataUrl,
} from "@/lib/booking/folio";
import { getClientActiveMembership } from "@/modules/memberships/service";
import {
  listClientNotifications,
  listFollowedShops,
} from "@/modules/client-portal/service";
import { DashboardShell } from "@/components/dashboard/DashboardShell";
import {
  ClientPortalClient,
  type ClientActiveOfferItem,
  type ClientAppointmentCard,
} from "@/components/dashboard/ClientPortalClient";

export const dynamic = "force-dynamic";

export default async function ClientDashboardPage() {
  const session = await getSession();
  if (!session) redirect("/clientes");
  if (session.role !== "CLIENT") redirect("/dashboard");

  // Legacy CRM user_id links alone are not proof of ownership. Fail closed until migration and review.
  const [emailVerified, clientRecords] = await Promise.all([
    isClientEmailVerified(session).catch(() => false),
    listApprovedClientRecords(session).catch(() => []),
  ]);

  const clientIds = clientRecords.map((c) => c.id);

  const [rawAppointments, clientReviews, loyaltyTxs, followedShops, notifications] =
    await Promise.all([
      clientIds.length > 0
        ? db
            .select({
              id: appointments.id,
              tenantSlug: tenants.slug,
              tenantName: tenants.name,
              currency: tenants.currency,
              locale: tenants.locale,
              startsAt: appointments.startsAt,
              status: appointments.status,
              priceCents: appointments.priceCents,
              manageToken: appointments.manageToken,
              reviewToken: appointments.reviewToken,
              barberName: barbers.displayName,
              serviceName: services.name,
            })
            .from(appointments)
            .innerJoin(tenants, eq(appointments.tenantId, tenants.id))
            .innerJoin(barbers, and(eq(appointments.barberId, barbers.id), eq(appointments.tenantId, barbers.tenantId)))
            .innerJoin(services, and(eq(appointments.serviceId, services.id), eq(appointments.tenantId, services.tenantId)))
            .innerJoin(clients, and(eq(appointments.clientId, clients.id), eq(appointments.tenantId, clients.tenantId)))
            .where(and(inArray(appointments.clientId, clientIds), eq(clients.userId, session.sub)))
            .orderBy(desc(appointments.startsAt))
            .limit(40)
        : [],
      clientIds.length > 0
        ? db
            .select({ appointmentId: reviews.appointmentId, rating: reviews.rating })
            .from(reviews)
            .innerJoin(clients, and(eq(reviews.clientId, clients.id), eq(reviews.tenantId, clients.tenantId)))
            .where(and(inArray(reviews.clientId, clientIds), eq(clients.userId, session.sub)))
        : [],
      clientIds.length > 0
        ? db
            .select({ pointsDelta: loyaltyTransactions.pointsDelta })
            .from(loyaltyTransactions)
            .innerJoin(clients, and(eq(loyaltyTransactions.clientId, clients.id), eq(loyaltyTransactions.tenantId, clients.tenantId)))
            .where(and(inArray(loyaltyTransactions.clientId, clientIds), eq(clients.userId, session.sub)))
        : [],
      listFollowedShops(session.sub).catch(() => []),
      listClientNotifications(session.sub).catch(() => []),
    ]);

  // Active offers from followed barbershops
  const followedIds = followedShops.map((s) => s.tenantId);
  const activeOffers: ClientActiveOfferItem[] =
    followedIds.length > 0
      ? await db
          .select({
            id: offPeakPromotions.id,
            tenantSlug: tenants.slug,
            tenantName: tenants.name,
            name: offPeakPromotions.name,
            discountPercent: offPeakPromotions.discountPercent,
            startHour: offPeakPromotions.startTime,
            endHour: offPeakPromotions.endTime,
          })
          .from(offPeakPromotions)
          .innerJoin(tenants, eq(offPeakPromotions.tenantId, tenants.id))
          .where(
            and(
              inArray(offPeakPromotions.tenantId, followedIds),
              eq(offPeakPromotions.isActive, true),
            ),
          )
      : [];

  // Optional active VIP membership on first linked client record
  let activeMembership: {
    planName: string;
    cutsRemaining: number;
    currentPeriodEnd: string;
  } | null = null;
  for (const rec of clientRecords) {
    const m = await getClientActiveMembership(rec.tenantId, rec.id);
    if (m) {
      activeMembership = {
        planName: m.planName,
        cutsRemaining: m.creditsRemaining ?? 0,
        currentPeriodEnd: m.currentPeriodEnd.toISOString(),
      };
      break;
    }
  }

  const ratingByAppointment = new Map(clientReviews.map((r) => [r.appointmentId, r.rating]));
  const pointsBalance = Math.max(
    0,
    loyaltyTxs.reduce((acc, t) => acc + t.pointsDelta, 0),
  );

  // Generate QR codes for upcoming appointments
  const appointmentCards: ClientAppointmentCard[] = await Promise.all(
    rawAppointments.map(async (a) => {
      const folio = formatAppointmentFolio(a.manageToken);
      const isUpcoming =
        a.status === "CONFIRMED" || a.status === "PENDING" || a.status === "IN_PROGRESS";
      const qrDataUrl = isUpcoming
        ? await generateBookingQrDataUrl(buildPublicBookingUrl(a.tenantSlug, a.manageToken))
        : "";
      return {
        id: a.id,
        tenantSlug: a.tenantSlug,
        tenantName: a.tenantName,
        currency: a.currency,
        locale: a.locale,
        startsAt: a.startsAt.toISOString(),
        status: a.status,
        priceCents: a.priceCents,
        manageToken: a.manageToken,
        reviewToken: a.reviewToken,
        folio,
        qrDataUrl,
        barberName: a.barberName,
        serviceName: a.serviceName,
        rating: ratingByAppointment.get(a.id) ?? null,
      };
    }),
  );

  return (
    <DashboardShell
      title="Vorantheus Clientes"
      roleLabel="Cuenta de Cliente"
      userName={session.fullName}
    >
      <ClientIdentityPanel email={session.email} initialVerified={emailVerified} />
      <ClientPortalClient
        userName={session.fullName}
        appointments={appointmentCards}
        initialFollowedShops={followedShops}
        initialNotifications={notifications}
        activeOffers={activeOffers}
        pointsBalance={pointsBalance}
        activeMembership={activeMembership}
      />
    </DashboardShell>
  );
}
