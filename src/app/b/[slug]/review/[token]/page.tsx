import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { appointments, barbers, services, tenants } from "@/db/schema";
import { ReviewFormClient } from "@/components/booking/ReviewFormClient";

export const dynamic = "force-dynamic";

export default async function ReviewPage(props: {
  params: Promise<{ slug: string; token: string }>;
}) {
  const { slug, token } = await props.params;

  const rows = await db
    .select({
      barberName: barbers.displayName,
      serviceName: services.name,
    })
    .from(appointments)
    .innerJoin(barbers, and(eq(appointments.barberId, barbers.id), eq(appointments.tenantId, barbers.tenantId)))
    .innerJoin(services, and(eq(appointments.serviceId, services.id), eq(appointments.tenantId, services.tenantId)))
    .innerJoin(tenants, and(eq(tenants.id, appointments.tenantId), eq(tenants.status, "ACTIVE")))
    .where(and(eq(appointments.reviewToken, token), eq(tenants.slug, slug)))
    .limit(1);

  if (rows.length === 0) notFound();

  return (
    <main className="min-h-screen px-6 py-16">
      <ReviewFormClient
        slug={slug}
        token={token}
        barberName={rows[0].barberName}
        serviceName={rows[0].serviceName}
      />
    </main>
  );
}
