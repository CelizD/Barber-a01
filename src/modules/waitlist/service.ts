import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  barbers,
  services,
  tenants,
  waitlistEntries,
  type WaitlistStatus,
  type WaitlistTimeWindow,
} from "@/db/schema";
import { normalizePhone } from "@/lib/format";
import { dispatchNotification } from "@/lib/integrations/notifications";
import { recordAuditLog } from "@/lib/audit";

export class WaitlistError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WaitlistError";
  }
}

export interface WaitlistRow {
  id: string;
  desiredDate: string;
  preferredTimeWindow: WaitlistTimeWindow;
  clientName: string;
  clientPhone: string;
  clientEmail: string | null;
  serviceName: string;
  barberName: string | null;
  status: WaitlistStatus;
  notifiedAt: string | null;
  createdAt: string;
}

/**
 * Pure helper verifying whether a freed UTC appointment slot matches a client's desired window.
 */
export function matchesTimeWindow(dateUtc: Date, window: WaitlistTimeWindow): boolean {
  if (window === "ANY") return true;
  const hour = dateUtc.getUTCHours();
  if (window === "MORNING") return hour >= 6 && hour < 12;
  if (window === "AFTERNOON") return hour >= 12 && hour < 17;
  if (window === "EVENING") return hour >= 17 && hour <= 23;
  return true;
}

export async function joinWaitlist(params: {
  tenantSlug: string;
  serviceId: string;
  barberId?: string | null;
  desiredDate: string;
  preferredTimeWindow?: WaitlistTimeWindow;
  clientName: string;
  clientPhone: string;
  clientEmail?: string | null;
}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.desiredDate)) {
    throw new WaitlistError("Fecha deseada inválida (formato YYYY-MM-DD)");
  }

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(and(eq(tenants.slug, params.tenantSlug), eq(tenants.status, "ACTIVE")))
    .limit(1);

  if (!tenant) {
    throw new WaitlistError("Barbería no encontrada o inactiva");
  }

  const [service] = await db
    .select()
    .from(services)
    .where(
      and(
        eq(services.id, params.serviceId),
        eq(services.tenantId, tenant.id),
        eq(services.isActive, true),
      ),
    )
    .limit(1);

  if (!service) {
    throw new WaitlistError("Servicio no disponible");
  }

  const phone = normalizePhone(params.clientPhone);
  if (phone.length < 8) {
    throw new WaitlistError("Ingresa un teléfono válido para recibir el aviso");
  }
  const email = params.clientEmail?.trim().toLowerCase() || null;

  const [created] = await db
    .insert(waitlistEntries)
    .values({
      tenantId: tenant.id,
      serviceId: service.id,
      barberId: params.barberId || null,
      desiredDate: params.desiredDate,
      preferredTimeWindow: params.preferredTimeWindow ?? "ANY",
      clientName: params.clientName.trim(),
      clientPhone: phone,
      clientEmail: email,
      status: "WAITING",
    })
    .returning();

  await dispatchNotification({
    tenantId: tenant.id,
    channel: "WHATSAPP",
    recipient: phone,
    template: "waitlist_joined",
    payload: {
      tenantName: tenant.name,
      clientName: created.clientName,
      message: `Quedaste anotado en la lista de espera de ${tenant.name} para el ${created.desiredDate}. Si alguien cancela, te avisaremos de inmediato.`,
    },
  });

  return created;
}

/**
 * Automatically triggered whenever an appointment is cancelled.
 * Finds matching WAITING waitlist clients for the freed date/barber/window,
 * marks them NOTIFIED, and dispatches WhatsApp + Email alerts with direct booking URL.
 */
export async function notifyWaitlistForFreedSlot(params: {
  tenantId: string;
  barberId: string;
  startsAt: Date;
}): Promise<{ notifiedCount: number }> {
  const desiredDate = params.startsAt.toISOString().slice(0, 10);

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, params.tenantId))
    .limit(1);

  if (!tenant || tenant.status !== "ACTIVE") {
    return { notifiedCount: 0 };
  }

  const [barber] = await db
    .select({ displayName: barbers.displayName })
    .from(barbers)
    .where(and(eq(barbers.id, params.barberId), eq(barbers.tenantId, params.tenantId)))
    .limit(1);

  const candidates = await db
    .select()
    .from(waitlistEntries)
    .where(
      and(
        eq(waitlistEntries.tenantId, params.tenantId),
        eq(waitlistEntries.desiredDate, desiredDate),
        eq(waitlistEntries.status, "WAITING"),
      ),
    )
    .orderBy(asc(waitlistEntries.createdAt));

  const matched = candidates.filter((entry) => {
    const barberMatches = !entry.barberId || entry.barberId === params.barberId;
    const windowMatches = matchesTimeWindow(params.startsAt, entry.preferredTimeWindow);
    return barberMatches && windowMatches;
  });

  if (matched.length === 0) {
    return { notifiedCount: 0 };
  }

  const appUrl = process.env.APP_URL ?? "http://localhost:3000";
  const bookingUrl = `${appUrl}/b/${tenant.slug}`;
  const hh = String(params.startsAt.getUTCHours()).padStart(2, "0");
  const mm = String(params.startsAt.getUTCMinutes()).padStart(2, "0");
  const barberName = barber?.displayName ?? "tu barbero";
  const now = new Date();

  let notifiedCount = 0;
  for (const entry of matched) {
    const [claimed] = await db.update(waitlistEntries).set({ status: "NOTIFIED", notifiedAt: now })
      .where(and(eq(waitlistEntries.id, entry.id), eq(waitlistEntries.tenantId, params.tenantId), eq(waitlistEntries.status, "WAITING")))
      .returning({ id: waitlistEntries.id });
    if (!claimed) continue;
    notifiedCount++;

    const payload = {
      tenantName: tenant.name,
      clientName: entry.clientName,
      barberName,
      startsAt: params.startsAt.toISOString(),
      message: `¡Se liberó un horario en ${tenant.name}! ${desiredDate} a las ${hh}:${mm} con ${barberName}. Resérvalo ahora antes que alguien más: ${bookingUrl}`,
    };

    await dispatchNotification({
      tenantId: tenant.id,
      channel: "WHATSAPP",
      recipient: entry.clientPhone,
      template: "waitlist_slot_opened",
      payload,
    });

    if (entry.clientEmail) {
      await dispatchNotification({
        tenantId: tenant.id,
        channel: "EMAIL",
        recipient: entry.clientEmail,
        template: "waitlist_slot_opened",
        payload,
      });
    }
  }

  await recordAuditLog({
    tenantId: tenant.id,
    action: "WAITLIST_AUTO_NOTIFIED",
    entityType: "waitlist_entry",
    metadata: { desiredDate, barberId: params.barberId, notifiedCount },
  });

  return { notifiedCount };
}

export async function listTenantWaitlist(tenantId: string): Promise<WaitlistRow[]> {
  const rows = await db
    .select({
      id: waitlistEntries.id,
      desiredDate: waitlistEntries.desiredDate,
      preferredTimeWindow: waitlistEntries.preferredTimeWindow,
      clientName: waitlistEntries.clientName,
      clientPhone: waitlistEntries.clientPhone,
      clientEmail: waitlistEntries.clientEmail,
      serviceName: services.name,
      barberName: barbers.displayName,
      status: waitlistEntries.status,
      notifiedAt: waitlistEntries.notifiedAt,
      createdAt: waitlistEntries.createdAt,
    })
    .from(waitlistEntries)
    .innerJoin(services, and(eq(waitlistEntries.serviceId, services.id), eq(waitlistEntries.tenantId, services.tenantId)))
    .leftJoin(barbers, and(eq(waitlistEntries.barberId, barbers.id), eq(waitlistEntries.tenantId, barbers.tenantId)))
    .where(eq(waitlistEntries.tenantId, tenantId))
    .orderBy(desc(waitlistEntries.createdAt))
    .limit(60);

  return rows.map((r) => ({
    ...r,
    notifiedAt: r.notifiedAt ? r.notifiedAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function updateWaitlistStatus(params: {
  tenantId: string;
  entryId: string;
  status: WaitlistStatus;
  actorUserId: string;
}) {
  const [updated] = await db
    .update(waitlistEntries)
    .set({ status: params.status })
    .where(and(eq(waitlistEntries.id, params.entryId), eq(waitlistEntries.tenantId, params.tenantId)))
    .returning();

  if (!updated) {
    throw new WaitlistError("Registro de lista de espera no encontrado");
  }

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "WAITLIST_STATUS_UPDATED",
    entityType: "waitlist_entry",
    entityId: updated.id,
    metadata: { status: updated.status },
  });

  return updated;
}
