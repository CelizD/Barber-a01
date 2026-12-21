import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appointments, barbers, clients, services } from "@/db/schema";
import {
  buildPublicBookingUrl,
  formatAppointmentFolio,
  generateBookingQrDataUrl,
} from "@/lib/booking/folio";
import { ManageBookingClient } from "@/components/booking/ManageBookingClient";

export const dynamic = "force-dynamic";

export default async function ManageBookingPage(props: {
  params: Promise<{ slug: string; token: string }>;
}) {
  const { slug, token } = await props.params;

  const rows = await db
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      status: appointments.status,
      barberId: appointments.barberId,
      serviceId: appointments.serviceId,
      reviewToken: appointments.reviewToken,
      barberName: barbers.displayName,
      serviceName: services.name,
      clientName: clients.fullName,
    })
    .from(appointments)
    .innerJoin(barbers, eq(appointments.barberId, barbers.id))
    .innerJoin(services, eq(appointments.serviceId, services.id))
    .innerJoin(clients, eq(appointments.clientId, clients.id))
    .where(eq(appointments.manageToken, token))
    .limit(1);

  if (rows.length === 0) notFound();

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
    </main>
  );
}
