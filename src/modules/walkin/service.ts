import { and, asc, eq, gte, inArray } from "drizzle-orm";
import QRCode from "qrcode";
import { db } from "@/db";
import {
  barbers,
  branches,
  services,
  tenants,
  walkinQueueEntries,
  type WalkInStatus,
} from "@/db/schema";
import { normalizePhone } from "@/lib/format";
import { dispatchNotification } from "@/lib/integrations/notifications";
import { recordAuditLog } from "@/lib/audit";

export class WalkInError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WalkInError";
  }
}

export interface WalkInEntryItem {
  id: string;
  ticketCode: string;
  clientName: string;
  clientPhone: string;
  serviceId: string;
  serviceName: string;
  durationMinutes: number;
  preferredBarberId: string | null;
  preferredBarberName: string | null;
  assignedBarberId: string | null;
  assignedBarberName: string | null;
  status: WalkInStatus;
  estimatedWaitMinutes: number;
  joinedAt: string;
  calledAt: string | null;
}

/**
 * Pure wait-time estimator based on waiting clients ahead, average service duration,
 * and active barbers currently serving.
 */
export function estimateQueueWaitMinutes(params: {
  waitingAheadCount: number;
  averageDurationMinutes: number;
  activeBarbersCount: number;
  inChairCount?: number;
}): number {
  const barbersCount = Math.max(1, params.activeBarbersCount);
  const avgDuration = Math.max(15, params.averageDurationMinutes);
  const effectiveAhead = params.waitingAheadCount + (params.inChairCount ? 0.5 : 0);
  if (effectiveAhead <= 0) return 0;
  return Math.ceil((effectiveAhead * avgDuration) / barbersCount);
}

/**
 * Picks the first active barber who is not currently busy (`IN_CHAIR` or `CALLED`).
 * Falls back to the first active barber if all are currently busy.
 */
export function pickNextFreeBarber<T extends { id: string }>(
  activeBarbers: T[],
  busyBarberIds: Set<string>,
): T | null {
  if (activeBarbers.length === 0) return null;
  const free = activeBarbers.find((b) => !busyBarberIds.has(b.id));
  return free ?? activeBarbers[0];
}

export function maskClientName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length <= 1) return parts[0] ?? "Cliente";
  return `${parts[0]} ${parts[1][0]?.toUpperCase() ?? ""}.`;
}

export async function getTenantWalkInQueue(tenantId: string): Promise<{
  entries: WalkInEntryItem[];
  waitingCount: number;
  estimatedNextWaitMinutes: number;
}> {
  const [activeBarbers, rows] = await Promise.all([
    db
      .select({ id: barbers.id, displayName: barbers.displayName })
      .from(barbers)
      .where(and(eq(barbers.tenantId, tenantId), eq(barbers.isActive, true))),
    db
      .select({
        id: walkinQueueEntries.id,
        ticketCode: walkinQueueEntries.ticketCode,
        clientName: walkinQueueEntries.clientName,
        clientPhone: walkinQueueEntries.clientPhone,
        serviceId: walkinQueueEntries.serviceId,
        serviceName: services.name,
        durationMinutes: services.durationMinutes,
        preferredBarberId: walkinQueueEntries.preferredBarberId,
        assignedBarberId: walkinQueueEntries.assignedBarberId,
        status: walkinQueueEntries.status,
        estimatedWaitMinutes: walkinQueueEntries.estimatedWaitMinutes,
        joinedAt: walkinQueueEntries.joinedAt,
        calledAt: walkinQueueEntries.calledAt,
      })
      .from(walkinQueueEntries)
      .innerJoin(services, and(eq(walkinQueueEntries.serviceId, services.id), eq(walkinQueueEntries.tenantId, services.tenantId)))
      .where(
        and(
          eq(walkinQueueEntries.tenantId, tenantId),
          inArray(walkinQueueEntries.status, ["WAITING", "CALLED", "IN_CHAIR"]),
        ),
      )
      .orderBy(asc(walkinQueueEntries.joinedAt)),
  ]);

  const barberNameMap = new Map(activeBarbers.map((b) => [b.id, b.displayName]));
  const inChairCount = rows.filter((r) => r.status === "IN_CHAIR").length;
  const waitingRows = rows.filter((r) => r.status === "WAITING");
  const avgDuration =
    waitingRows.length > 0
      ? Math.round(
          waitingRows.reduce((acc, r) => acc + r.durationMinutes, 0) / waitingRows.length,
        )
      : 35;

  let waitingIndex = 0;
  const entries: WalkInEntryItem[] = rows.map((r) => {
    const liveWait =
      r.status === "WAITING"
        ? estimateQueueWaitMinutes({
            waitingAheadCount: waitingIndex++,
            averageDurationMinutes: avgDuration,
            activeBarbersCount: activeBarbers.length,
            inChairCount,
          })
        : 0;

    return {
      id: r.id,
      ticketCode: r.ticketCode,
      clientName: r.clientName,
      clientPhone: r.clientPhone,
      serviceId: r.serviceId,
      serviceName: r.serviceName,
      durationMinutes: r.durationMinutes,
      preferredBarberId: r.preferredBarberId,
      preferredBarberName: r.preferredBarberId ? (barberNameMap.get(r.preferredBarberId) ?? null) : null,
      assignedBarberId: r.assignedBarberId,
      assignedBarberName: r.assignedBarberId ? (barberNameMap.get(r.assignedBarberId) ?? null) : null,
      status: r.status,
      estimatedWaitMinutes: liveWait,
      joinedAt: r.joinedAt.toISOString(),
      calledAt: r.calledAt ? r.calledAt.toISOString() : null,
    };
  });

  const estimatedNextWaitMinutes = estimateQueueWaitMinutes({
    waitingAheadCount: waitingRows.length,
    averageDurationMinutes: avgDuration,
    activeBarbersCount: activeBarbers.length,
    inChairCount,
  });

  return {
    entries,
    waitingCount: waitingRows.length,
    estimatedNextWaitMinutes,
  };
}

export async function getWalkInReceptionQr(tenantSlug: string): Promise<{
  walkInUrl: string;
  qrDataUrl: string;
}> {
  const appUrl = process.env.APP_URL ?? "http://localhost:3000";
  const walkInUrl = `${appUrl}/b/${tenantSlug}/walkin`;
  const qrDataUrl = await QRCode.toDataURL(walkInUrl, {
    margin: 1,
    width: 220,
    color: { dark: "#09090b", light: "#f4f1ea" },
  });
  return { walkInUrl, qrDataUrl };
}

export async function joinWalkInQueue(params: {
  tenantSlug: string;
  clientName: string;
  clientPhone: string;
  serviceId: string;
  preferredBarberId?: string | null;
  notes?: string | null;
}) {
  const [tenant] = await db
    .select()
    .from(tenants)
    .where(and(eq(tenants.slug, params.tenantSlug), eq(tenants.status, "ACTIVE")))
    .limit(1);

  if (!tenant) {
    throw new WalkInError("Barbería no encontrada o inactiva");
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
    throw new WalkInError("Servicio no disponible");
  }

  const phone = normalizePhone(params.clientPhone);
  if (phone.length < 8) {
    throw new WalkInError("Ingresa un teléfono válido para avisarte cuando sea tu turno");
  }

  const [primaryBranch] = await db
    .select({ id: branches.id })
    .from(branches)
    .where(and(eq(branches.tenantId, tenant.id), eq(branches.isPrimary, true)))
    .limit(1);

  const startOfToday = new Date();
  startOfToday.setUTCHours(0, 0, 0, 0);

  const [todayEntries, queueState] = await Promise.all([
    db
      .select({ id: walkinQueueEntries.id })
      .from(walkinQueueEntries)
      .where(
        and(
          eq(walkinQueueEntries.tenantId, tenant.id),
          gte(walkinQueueEntries.joinedAt, startOfToday),
        ),
      ),
    getTenantWalkInQueue(tenant.id),
  ]);

  const ticketCode = `W-${String(todayEntries.length + 1).padStart(3, "0")}`;

  const [created] = await db
    .insert(walkinQueueEntries)
    .values({
      tenantId: tenant.id,
      branchId: primaryBranch?.id ?? null,
      ticketCode,
      clientName: params.clientName.trim(),
      clientPhone: phone,
      serviceId: service.id,
      preferredBarberId: params.preferredBarberId || null,
      status: "WAITING",
      estimatedWaitMinutes: queueState.estimatedNextWaitMinutes,
      notes: params.notes?.trim() || null,
    })
    .returning();

  await dispatchNotification({
    tenantId: tenant.id,
    channel: "WHATSAPP",
    recipient: phone,
    template: "walkin_joined",
    payload: {
      tenantName: tenant.name,
      clientName: created.clientName,
      message: `Turno ${ticketCode} registrado en ${tenant.name}. Tiempo estimado de espera: ~${created.estimatedWaitMinutes} min.`,
    },
  });

  return {
    entry: created,
    serviceName: service.name,
    positionInQueue: queueState.waitingCount + 1,
  };
}

export async function callNextWalkIn(params: {
  tenantId: string;
  actorUserId: string;
  barberId?: string | null;
}) {
  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, params.tenantId))
    .limit(1);

  const activeBarbers = await db
    .select()
    .from(barbers)
    .where(and(eq(barbers.tenantId, params.tenantId), eq(barbers.isActive, true)));

  if (activeBarbers.length === 0) {
    throw new WalkInError("No hay barberos activos disponibles");
  }

  const currentActiveEntries = await db
    .select()
    .from(walkinQueueEntries)
    .where(
      and(
        eq(walkinQueueEntries.tenantId, params.tenantId),
        inArray(walkinQueueEntries.status, ["WAITING", "CALLED", "IN_CHAIR"]),
      ),
    )
    .orderBy(asc(walkinQueueEntries.joinedAt));

  const busyBarberIds = new Set(
    currentActiveEntries
      .filter((e) => (e.status === "CALLED" || e.status === "IN_CHAIR") && e.assignedBarberId)
      .map((e) => e.assignedBarberId as string),
  );

  const waiting = currentActiveEntries.filter((e) => e.status === "WAITING");
  if (waiting.length === 0) {
    throw new WalkInError("No hay clientes esperando en la fila virtual");
  }

  const nextEntry = params.barberId
    ? (waiting.find(
        (e) => !e.preferredBarberId || e.preferredBarberId === params.barberId,
      ) ?? waiting[0])
    : waiting[0];

  let assignedBarber = params.barberId
    ? activeBarbers.find((b) => b.id === params.barberId) ?? null
    : null;

  if (!assignedBarber && nextEntry.preferredBarberId) {
    assignedBarber = activeBarbers.find((b) => b.id === nextEntry.preferredBarberId) ?? null;
  }

  if (!assignedBarber) {
    assignedBarber = pickNextFreeBarber(activeBarbers, busyBarberIds);
  }

  if (!assignedBarber) {
    throw new WalkInError("No se pudo asignar un barbero libre");
  }

  const [updated] = await db
    .update(walkinQueueEntries)
    .set({
      status: "CALLED",
      assignedBarberId: assignedBarber.id,
      calledAt: new Date(),
    })
    .where(and(eq(walkinQueueEntries.id, nextEntry.id), eq(walkinQueueEntries.tenantId, params.tenantId), eq(walkinQueueEntries.status, "WAITING")))
    .returning();

  if (!updated) throw new WalkInError("La fila cambió; actualiza e intenta nuevamente");
  await dispatchNotification({
    tenantId: params.tenantId,
    channel: "WHATSAPP",
    recipient: updated.clientPhone,
    template: "walkin_called",
    payload: {
      tenantName: tenant?.name ?? "Vorantheus Barber",
      clientName: updated.clientName,
      message: `¡Turno ${updated.ticketCode}, es tu momento! Pasa a la silla con ${assignedBarber.displayName}.`,
    },
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "WALKIN_CLIENT_CALLED",
    entityType: "walkin_queue_entry",
    entityId: updated.id,
    metadata: { ticketCode: updated.ticketCode, assignedBarberId: assignedBarber.id },
  });

  return { entry: updated, assignedBarberName: assignedBarber.displayName };
}

export async function updateWalkInStatus(params: {
  tenantId: string;
  entryId: string;
  status: WalkInStatus;
  actorUserId: string;
}) {
  const [updated] = await db
    .update(walkinQueueEntries)
    .set({
      status: params.status,
      completedAt: params.status === "COMPLETED" ? new Date() : undefined,
    })
    .where(
      and(
        eq(walkinQueueEntries.id, params.entryId),
        eq(walkinQueueEntries.tenantId, params.tenantId),
      ),
    )
    .returning();

  if (!updated) {
    throw new WalkInError("Turno de fila no encontrado");
  }

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "WALKIN_STATUS_UPDATED",
    entityType: "walkin_queue_entry",
    entityId: updated.id,
    metadata: { status: updated.status, ticketCode: updated.ticketCode },
  });

  return updated;
}
