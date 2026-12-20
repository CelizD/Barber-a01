import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { Scissors } from "lucide-react";
import { db } from "@/db";
import { barbers, services, tenants } from "@/db/schema";
import { getTenantWalkInQueue, maskClientName } from "@/modules/walkin/service";
import { PublicWalkInClient } from "@/components/walkin/PublicWalkInClient";

export const dynamic = "force-dynamic";

export default async function PublicWalkInPage(props: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await props.params;
  const [tenant] = await db
    .select()
    .from(tenants)
    .where(and(eq(tenants.slug, slug), eq(tenants.status, "ACTIVE")))
    .limit(1);

  if (!tenant) notFound();

  const [activeServices, activeBarbers, queue] = await Promise.all([
    db
      .select({ id: services.id, name: services.name, durationMinutes: services.durationMinutes })
      .from(services)
      .where(and(eq(services.tenantId, tenant.id), eq(services.isActive, true))),
    db
      .select({ id: barbers.id, displayName: barbers.displayName })
      .from(barbers)
      .where(and(eq(barbers.tenantId, tenant.id), eq(barbers.isActive, true))),
    getTenantWalkInQueue(tenant.id),
  ]);

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b border-white/[0.08] bg-[#09090b]/90 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <Link href={`/b/${tenant.slug}`} className="flex items-center gap-2.5">
            <span className="h-8 w-8 rounded-md bg-[#c9a45c]/15 border border-[#c9a45c]/35 flex items-center justify-center text-[#c9a45c]">
              <Scissors className="h-4 w-4" />
            </span>
            <span className="font-serif text-lg font-semibold tracking-wide">{tenant.name}</span>
          </Link>
          <Link href={`/b/${tenant.slug}`} className="btn-ghost px-3 py-1.5 rounded text-xs">
            Reservar cita con hora
          </Link>
        </div>
      </header>

      <main className="max-w-6xl mx-auto w-full px-6 py-10 flex-1">
        <div className="mb-8">
          <p className="text-xs uppercase tracking-[0.2em] text-[#c9a45c] font-semibold">
            Pantalla de Recepción en Vivo
          </p>
          <h1 className="font-serif text-4xl font-semibold mt-1">Fila Virtual Walk-in</h1>
        </div>

        <PublicWalkInClient
          tenantSlug={tenant.slug}
          tenantName={tenant.name}
          services={activeServices}
          barbers={activeBarbers}
          initialQueue={{
            waitingCount: queue.waitingCount,
            estimatedNextWaitMinutes: queue.estimatedNextWaitMinutes,
            entries: queue.entries.map((e) => ({
              id: e.id,
              ticketCode: e.ticketCode,
              displayName: maskClientName(e.clientName),
              serviceName: e.serviceName,
              assignedBarberName: e.assignedBarberName,
              status: e.status,
              estimatedWaitMinutes: e.estimatedWaitMinutes,
            })),
          }}
        />
      </main>
    </div>
  );
}
