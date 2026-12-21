import { notFound } from "next/navigation";
import { and, eq , sql } from "drizzle-orm";
import { db } from "@/db";
import { appointments, barbers, clients, services, tenants } from "@/db/schema";
import {
  buildPublicBookingUrl,
  formatAppointmentFolio,
  generateBookingQrDataUrl,
} from "@/lib/booking/folio";
import { listPublicInventory } from "@/modules/inventory/service";
import { bookingProductCheckoutAvailable, getBookingProductOrder } from "@/modules/booking/product-checkout";
import { PublicProductCart } from "@/components/booking/PublicProductCart";
import { ManageBookingClient } from "@/components/booking/ManageBookingClient";

export const dynamic = "force-dynamic";

export default async function ManageBookingPage(props: {
  params: Promise<{ slug: string; token: string }>;
}) {
  const { slug, token } = await props.params;

  const rows = await db
    .select({
      id: appointments.id,
      tenantId: tenants.id,
      currency: tenants.currency,
      locale: tenants.locale,
      tenantStatus: tenants.status,
      startsAt: appointments.startsAt,
      status: appointments.status,
      barberId: appointments.barberId,
      serviceId: appointments.serviceId,
      reviewToken: appointments.reviewToken,
      barberName: barbers.displayName,
      serviceName: services.name,
      clientName: sql<string>`coalesce(${appointments.bookingContactName}, ${clients.fullName})`,
    })
    .from(appointments)
    .innerJoin(tenants, eq(appointments.tenantId, tenants.id))
    .innerJoin(barbers, and(eq(appointments.barberId, barbers.id), eq(appointments.tenantId, barbers.tenantId)))
    .innerJoin(services, and(eq(appointments.serviceId, services.id), eq(appointments.tenantId, services.tenantId)))
    .innerJoin(clients, and(eq(appointments.clientId, clients.id), eq(appointments.tenantId, clients.tenantId)))
    .where(and(eq(appointments.manageToken, token), eq(tenants.slug, slug)))
    .limit(1);

  if (rows.length === 0) notFound();

  const booking = rows[0];
  const checkoutEnabled = booking.tenantStatus === "ACTIVE" && ["PENDING", "CONFIRMED"].includes(booking.status) && booking.startsAt > new Date() && await bookingProductCheckoutAvailable(booking.tenantId, booking.currency);
  const [products, order] = await Promise.all([
    checkoutEnabled ? listPublicInventory(booking.tenantId) : Promise.resolve([]),
    getBookingProductOrder(slug, token),
  ]);
  const folio = formatAppointmentFolio(token);
  const qrDataUrl = await generateBookingQrDataUrl(buildPublicBookingUrl(slug, token));

  return (
    <main className="min-h-screen px-6 py-16">
      <ManageBookingClient
        slug={slug}
        token={token}
        folio={folio}
        qrDataUrl={qrDataUrl}
        initialBooking={{
          ...rows[0],
          startsAt: rows[0].startsAt.toISOString(),
        }}
      />
      {(checkoutEnabled || order) && <div className="mx-auto max-w-3xl">
        <PublicProductCart slug={slug} currency={booking.currency} locale={booking.locale} products={products}
          bookingToken={token} checkoutEnabled={checkoutEnabled} initialOrder={order} />
      </div>}
    </main>
  );
}
