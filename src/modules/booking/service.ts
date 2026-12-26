import { randomBytes } from "node:crypto";
import { and, eq, gt, inArray, lt, lte, notExists, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  appointmentPaymentLinks,
  barbers,
  barberServices,
  branches,
  clients,
  giftCardRedemptions,
  services,
  tenants,
  timeBlocks,
  type AppointmentStatus,
} from "@/db/schema";
import { formatCurrency, normalizePhone } from "@/lib/format";
import { sendBookingConfirmationNotifications } from "@/lib/integrations/notifications";
import { recordAuditLog } from "@/lib/audit";
import { notifyWaitlistForFreedSlot } from "@/modules/waitlist/service";
import { redeemGiftCardInTx, restoreBookingRedemptionsInTx } from "@/modules/giftcards/service";
import { canRestoreBookingVoucher } from "@/modules/giftcards/policy";
import { notifyTenantStaffOnNewBooking } from "@/modules/push/service";
import { validateSlotAgainstBarberSchedule } from "@/modules/booking/availability";

export class BookingConflictError extends Error {
  constructor(message = "El horario seleccionado ya no está disponible") {
    super(message);
    this.name = "BookingConflictError";
  }
}

export class BookingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BookingValidationError";
  }
}

function generateToken(prefix: string): string {
  return `${prefix}_${randomBytes(16).toString("hex")}`;
}

function isExclusionViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code === "23P01" || e.cause?.code === "23P01";
}

export async function createPublicBooking(params: {
  tenantSlug: string;
  barberId: string;
  serviceId: string;
  startsAtIso: string;
  clientName: string;
  clientPhone: string;
  clientEmail?: string | null;
  voucherCode?: string | null;
  notes?: string | null;
}) {
  const [tenant] = await db
    .select()
    .from(tenants)
    .where(and(eq(tenants.slug, params.tenantSlug), eq(tenants.status, "ACTIVE")))
    .limit(1);

  if (!tenant) {
    throw new BookingValidationError("Barbería no encontrada o inactiva");
  }

  const [barber] = await db
    .select()
    .from(barbers)
    .where(
      and(
        eq(barbers.id, params.barberId),
        eq(barbers.tenantId, tenant.id),
        eq(barbers.isActive, true),
      ),
    )
    .limit(1);

  if (!barber) {
    throw new BookingValidationError("Barbero no disponible");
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
    throw new BookingValidationError("Servicio no disponible");
  }

  const [customLink] = await db
    .select()
    .from(barberServices)
    .where(and(eq(barberServices.tenantId, tenant.id), eq(barberServices.barberId, barber.id), eq(barberServices.serviceId, service.id)))
    .limit(1);

  if (!customLink) {
    const anyBarberLinks = await db
      .select({ id: barberServices.id })
      .from(barberServices)
      .where(and(eq(barberServices.tenantId, tenant.id), eq(barberServices.barberId, barber.id)))
      .limit(1);
    if (anyBarberLinks.length > 0) {
      throw new BookingValidationError("Este barbero no ofrece el servicio seleccionado");
    }
  }

  const durationMinutes = customLink?.customDurationMinutes ?? service.durationMinutes;
  const priceCents = customLink?.customPriceCents ?? service.priceCents;

  const startsAt = new Date(params.startsAtIso);
  if (Number.isNaN(startsAt.getTime()) || startsAt.getTime() <= Date.now()) {
    throw new BookingValidationError("La fecha y hora de la cita debe estar en el futuro");
  }
  const endsAt = new Date(startsAt.getTime() + durationMinutes * 60_000);

  // Check time blocks first (returns 409 Conflict)
  const overlappingBlocks = await db
    .select({ id: timeBlocks.id })
    .from(timeBlocks)
    .where(
      and(
        eq(timeBlocks.tenantId, tenant.id),
        eq(timeBlocks.barberId, barber.id),
        lt(timeBlocks.startsAt, endsAt),
        gt(timeBlocks.endsAt, startsAt),
      ),
    )
    .limit(1);

  if (overlappingBlocks.length > 0) {
    throw new BookingConflictError("El barbero tiene un bloqueo en ese horario");
  }

  // Validate barber working hours in tenant's local timezone
  const scheduleCheck = await validateSlotAgainstBarberSchedule({
    tenantId: tenant.id,
    barberId: barber.id,
    timeZone: tenant.timezone || "America/Mexico_City",
    startsAt,
    endsAt,
  });
  if (!scheduleCheck.ok) {
    throw new BookingValidationError(scheduleCheck.reason);
  }

  const phone = normalizePhone(params.clientPhone);
  if (phone.length < 8) {
    throw new BookingValidationError("Ingresa un teléfono válido");
  }
  const email = params.clientEmail?.trim().toLowerCase() || null;

  // Resolve primary branch for multi-branch readiness
  let branchId = barber.branchId;
  if (!branchId) {
    const [primaryBranch] = await db
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.tenantId, tenant.id), eq(branches.isPrimary, true)))
      .limit(1);
    branchId = primaryBranch?.id ?? null;
  }

  const depositCents = tenant.depositRequired
    ? Math.round((priceCents * tenant.depositPercent) / 100)
    : 0;
  const depositStatus = tenant.depositRequired && depositCents > 0 ? "PENDING" : "NOT_REQUIRED";

  let recognizedReturningClient = false;

  try {
    const result = await db.transaction(async (tx) => {
      // Serialize contenders for the same tenant/barber before any CRM or
      // voucher writes. The exclusion constraint remains the final DB guard.
      // Two int4 keys use a dedicated namespace; hash collisions only serialize.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(41032, hashtext(${tenant.id + ":" + barber.id}))`);
      const [occupied] = await tx.select({ id: appointments.id }).from(appointments)
        .where(and(
          eq(appointments.tenantId, tenant.id),
          eq(appointments.barberId, barber.id),
          inArray(appointments.status, ["PENDING", "CONFIRMED", "IN_PROGRESS"]),
          lt(appointments.startsAt, endsAt),
          gt(appointments.endsAt, startsAt),
        )).limit(1);
      if (occupied) throw new BookingConflictError();
      // A public booking is not proof of identity. Reuse the tenant's phone
      // index for scheduling, but never modify a historical profile from this flow.
      const findByPhone = () => tx.select().from(clients)
        .where(and(eq(clients.tenantId, tenant.id), eq(clients.phone, phone))).limit(1);
      let [clientRecord] = await findByPhone();
      if (clientRecord) {
        recognizedReturningClient = true;
      } else {
        const [created] = await tx.insert(clients).values({
          tenantId: tenant.id, fullName: params.clientName.trim(), phone, email,
          visitsCount: 0, isFrequent: false,
        }).onConflictDoNothing({ target: [clients.tenantId, clients.phone] }).returning();
        if (created) clientRecord = created;
        else {
          [clientRecord] = await findByPhone();
          recognizedReturningClient = true;
        }
      }
      if (!clientRecord) throw new BookingValidationError("No fue posible registrar el contacto");

      let effectivePriceCents = priceCents;
      let effectiveDepositCents = depositCents;
      let effectiveDepositStatus: "NOT_REQUIRED" | "PENDING" | "PAID" = depositStatus;
      let effectiveStatus: AppointmentStatus = tenant.depositRequired ? "PENDING" : "CONFIRMED";
      let voucherRedemptionId: string | null = null;
      let voucherSummaryNote = "";
      let voucherDiscountCents = 0;

      if (params.voucherCode && params.voucherCode.trim().length > 0) {
        const redeemed = await redeemGiftCardInTx(tx, {
          tenantId: tenant.id,
          code: params.voucherCode,
          targetAmountCents: priceCents,
          serviceAmountCents: priceCents,
          serviceId: service.id,
          channel: "BOOKING",
          notes: `Canje en reserva online (${service.name})`,
        });
        voucherRedemptionId = redeemed.redemptionId;
        voucherDiscountCents = redeemed.discountCents;
        effectivePriceCents = Math.max(0, priceCents - redeemed.discountCents);
        if (effectivePriceCents === 0) {
          effectiveDepositCents = 0;
          effectiveDepositStatus = "PAID";
          effectiveStatus = "CONFIRMED";
        } else if (tenant.depositRequired) {
          effectiveDepositCents = Math.round((effectivePriceCents * tenant.depositPercent) / 100);
          effectiveDepositStatus = effectiveDepositCents > 0 ? "PENDING" : "NOT_REQUIRED";
        }
        voucherSummaryNote =
          redeemed.type === "PREPAID_PACKAGE"
            ? `[Paquete ${redeemed.code}: 1 uso canjeado]`
            : `[Gift Card ${redeemed.code}: -$${(redeemed.discountCents / 100).toFixed(2)}]`;
      }

      const mergedNotes =
        [params.notes?.trim(), voucherSummaryNote].filter(Boolean).join(" · ") || null;

      const [appointment] = await tx
        .insert(appointments)
        .values({
          tenantId: tenant.id,
          branchId,
          barberId: barber.id,
          clientId: clientRecord.id,
          serviceId: service.id,
          startsAt,
          endsAt,
          status: effectiveStatus,
          priceCents: effectivePriceCents,
          tipCents: 0,
          depositCents: effectiveDepositCents,
          depositStatus: effectiveDepositStatus,
          bookingContactName: params.clientName.trim(),
          bookingContactPhone: phone,
          bookingContactEmail: email,
          manageToken: generateToken("mng"),
          reviewToken: generateToken("rev"),
          notes: mergedNotes,
        })
        .returning();

      if (voucherRedemptionId) {
        await tx
          .update(giftCardRedemptions)
          .set({ appointmentId: appointment.id })
          .where(eq(giftCardRedemptions.id, voucherRedemptionId));
      }

      return { appointment, client: clientRecord, voucherDiscountCents };
    });

    const appUrl = process.env.APP_URL ?? "http://localhost:3000";
    const manageUrl = `${appUrl}/b/${tenant.slug}/booking/${result.appointment.manageToken}`;

    await sendBookingConfirmationNotifications({
      tenantId: tenant.id,
      tenantName: tenant.name,
      appointmentId: result.appointment.id,
      clientName: params.clientName.trim(),
      clientPhone: phone,
      clientEmail: email,
      barberName: barber.displayName,
      serviceName: service.name,
      startsAtIso: result.appointment.startsAt.toISOString(),
      manageUrl,
      pending: result.appointment.status === "PENDING",
      depositAmount:
        result.appointment.depositStatus === "PENDING" && result.appointment.depositCents > 0
          ? formatCurrency(result.appointment.depositCents, tenant.currency, tenant.locale)
          : null,
    });

    await notifyTenantStaffOnNewBooking({
      tenantId: tenant.id,
      barberId: barber.id,
      clientName: params.clientName.trim(),
      serviceName: service.name,
      barberName: barber.displayName,
      startsAtIso: result.appointment.startsAt.toISOString(),
    }).catch(() => undefined);

    return {
      appointment: result.appointment,
      client: result.client,
      barber,
      service,
      tenant,
      recognizedReturningClient,
      manageUrl,
    };
  } catch (err) {
    if (isExclusionViolation(err)) {
      throw new BookingConflictError(
        "Ese horario acaba de ser reservado por otro cliente. Por favor elige otro bloque.",
      );
    }
    throw err;
  }
}

export async function updateAppointmentStatus(params: {
  tenantId: string;
  appointmentId: string;
  // Required by the API for BARBER; owners and receptionists may act on any appointment in their tenant.
  barberId?: string;
  status: AppointmentStatus;
  tipCents?: number;
  actorUserId: string;
}) {
  const scope = and(
    eq(appointments.id, params.appointmentId),
    eq(appointments.tenantId, params.tenantId),
    params.barberId ? eq(appointments.barberId, params.barberId) : undefined,
  );
  const { existing, updated } = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(appointments).where(scope).limit(1).for("update");
    if (!existing) throw new BookingValidationError("Cita no encontrada");

    const [link]=await tx.select({id:appointmentPaymentLinks.appointmentId}).from(appointmentPaymentLinks).where(eq(appointmentPaymentLinks.appointmentId,existing.id)).limit(1);
    if(existing.status!==params.status && ["CANCELLED","COMPLETED","NO_SHOW"].includes(existing.status)) throw new BookingValidationError("La cita tiene estado final");
    if(link&&existing.depositStatus==="PENDING"&&params.status!==existing.status) throw new BookingValidationError("Anticipo pendiente; utiliza conciliación");
    if(link&&existing.depositStatus==="PAID"&&params.status==="CANCELLED") throw new BookingValidationError("Concilia el reembolso del anticipo antes de cancelar");
    // Guard against legacy inconsistent foreign references before mutating any record.
    const [linkedBarber] = await tx.select({ id: barbers.id }).from(barbers)
      .where(and(eq(barbers.id, existing.barberId), eq(barbers.tenantId, params.tenantId))).limit(1);
    const [linkedService] = await tx.select({ id: services.id }).from(services)
      .where(and(eq(services.id, existing.serviceId), eq(services.tenantId, params.tenantId))).limit(1);
    const [client] = await tx.select().from(clients)
      .where(and(eq(clients.id, existing.clientId), eq(clients.tenantId, params.tenantId))).limit(1).for("update");
    if (!linkedBarber || !linkedService || !client) throw new BookingValidationError("Cita no encontrada");

    const changedAt = new Date();
    const [updated] = await tx.update(appointments).set({
      status: params.status,
      tipCents: params.tipCents !== undefined ? params.tipCents : existing.tipCents,
      updatedAt: changedAt,
    }).where(scope).returning();

    if (params.status === "CANCELLED" && canRestoreBookingVoucher(existing.status, existing.startsAt, changedAt)) {
      await restoreBookingRedemptionsInTx(tx, { tenantId: params.tenantId, appointmentId: existing.id, actorUserId: params.actorUserId, at: changedAt });
    }

    if (existing.status !== "COMPLETED" && params.status === "COMPLETED") {
      const nextVisits = client.visitsCount + 1;
      await tx.update(clients).set({
        visitsCount: nextVisits, isFrequent: nextVisits >= 3,
        lastVisitAt: new Date(), updatedAt: new Date(),
      }).where(and(eq(clients.id, client.id), eq(clients.tenantId, params.tenantId)));
    }
    return { existing, updated };
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "APPOINTMENT_STATUS_UPDATED",
    entityType: "appointment",
    entityId: updated.id,
    metadata: { from: existing.status, to: params.status, tipCents: updated.tipCents },
  });

  if (existing.status !== "CANCELLED" && params.status === "CANCELLED") {
    await notifyWaitlistForFreedSlot({
      tenantId: existing.tenantId, barberId: existing.barberId, startsAt: existing.startsAt,
    });
  }
  return updated;
}

export async function rescheduleBookingByToken(params: {
  manageToken: string;
  tenantSlug?: string;
  newStartsAtIso: string;
}) {
  const [existing] = await db
    .select()
    .from(appointments)
    .where(eq(appointments.manageToken, params.manageToken))
    .limit(1);

  if (!existing) {
    throw new BookingValidationError("Enlace de cita inválido");
  }
  if (!["PENDING", "CONFIRMED"].includes(existing.status)) {
    throw new BookingValidationError("Esta cita ya no puede reprogramarse");
  }

  const durationMs = existing.endsAt.getTime() - existing.startsAt.getTime();
  const newStart = new Date(params.newStartsAtIso);
  if (Number.isNaN(newStart.getTime()) || newStart.getTime() <= Date.now()) {
    throw new BookingValidationError("La nueva fecha debe estar en el futuro");
  }
  const newEnd = new Date(newStart.getTime() + durationMs);

  const [tenant] = await db
    .select({ timezone: tenants.timezone })
    .from(tenants)
    .where(and(eq(tenants.id, existing.tenantId), eq(tenants.status, "ACTIVE"),params.tenantSlug?eq(tenants.slug,params.tenantSlug):undefined))
    .limit(1);

  if(!tenant)throw new BookingValidationError("Enlace inválido");
  const [barber] = await db
    .select({ isActive: barbers.isActive })
    .from(barbers)
    .where(and(eq(barbers.id, existing.barberId), eq(barbers.tenantId, existing.tenantId)))
    .limit(1);
  if (!barber?.isActive) {
    throw new BookingValidationError("Este barbero ya no está disponible. Contacta a la barbería para cambiar tu cita.");
  }
  const scheduleCheck = await validateSlotAgainstBarberSchedule({
    tenantId: existing.tenantId,
    barberId: existing.barberId,
    timeZone: tenant?.timezone || "America/Mexico_City",
    startsAt: newStart,
    endsAt: newEnd,
  });
  if (!scheduleCheck.ok) {
    throw new BookingValidationError(scheduleCheck.reason);
  }

  try {
    const [updated] = await db
      .update(appointments)
      .set({
        startsAt: newStart,
        endsAt: newEnd,
        updatedAt: new Date(),
      })
      .where(and(eq(appointments.id,existing.id),eq(appointments.tenantId,existing.tenantId),eq(appointments.status,existing.status)))
      .returning();
    if(!updated)throw new BookingValidationError("La cita cambió; reintenta");
    return updated;
  } catch (err) {
    if (isExclusionViolation(err)) {
      throw new BookingConflictError("El nuevo horario ya está ocupado");
    }
    throw err;
  }
}

export async function expirePendingDeposits(maxAgeMinutes = 30): Promise<number> {
  const cutoff = new Date(Date.now() - maxAgeMinutes * 60_000);
  const eligible = and(
    eq(appointments.status, "PENDING"),
    eq(appointments.depositStatus, "PENDING"),
    lte(appointments.createdAt, cutoff),
    notExists(db.select({ id: appointmentPaymentLinks.appointmentId }).from(appointmentPaymentLinks)
      .where(eq(appointmentPaymentLinks.appointmentId, appointments.id))),
  );
  const candidates = await db.select({ id: appointments.id, tenantId: appointments.tenantId })
    .from(appointments).where(eligible).orderBy(appointments.id);
  let expiredCount = 0;
  let failures = 0;
  for (const candidate of candidates) {
    try {
      const row = await db.transaction(async (tx) => {
        const [locked] = await tx.select().from(appointments)
          .where(and(eq(appointments.id, candidate.id), eq(appointments.tenantId, candidate.tenantId), eligible))
          .for("update");
        if (!locked) return null;
        // Recheck after taking the appointment lock: a provider binding may have
        // been committed while this job was waiting for that lock.
        const [link] = await tx.select({ id: appointmentPaymentLinks.appointmentId }).from(appointmentPaymentLinks)
          .where(eq(appointmentPaymentLinks.appointmentId, locked.id)).limit(1);
        if (link) return null;
        const at = new Date();
        await tx.update(appointments).set({ status: "CANCELLED", updatedAt: at })
          .where(and(eq(appointments.id, locked.id), eq(appointments.tenantId, locked.tenantId)));
        if (canRestoreBookingVoucher(locked.status, locked.startsAt, at)) {
          await restoreBookingRedemptionsInTx(tx, { tenantId: locked.tenantId, appointmentId: locked.id, at });
        }
        return locked;
      });
      if (row) {
        expiredCount++;
        await notifyWaitlistForFreedSlot({ tenantId: row.tenantId, barberId: row.barberId,
          startsAt: row.startsAt }).catch(() => undefined);
      }
    } catch {
      // Isolate bad historic data; leave that appointment unchanged and let the
      // cron coordinator report/retry the failed job without exposing secrets.
      failures++;
    }
  }
  if (failures) throw new BookingValidationError("No se pudieron conciliar todas las citas vencidas");
  return expiredCount;
}

export async function cancelBookingByToken(manageToken:string,tenantSlug?:string){
 const {existing,updated}=await db.transaction(async tx=>{
  const [existing]=await tx.select().from(appointments).where(eq(appointments.manageToken,manageToken)).for("update");
  if(!existing)throw new BookingValidationError("Enlace inválido");
  if(tenantSlug){const [tenant]=await tx.select({id:tenants.id}).from(tenants).where(and(eq(tenants.id,existing.tenantId),eq(tenants.slug,tenantSlug))).limit(1);if(!tenant)throw new BookingValidationError("Enlace inválido");}
  if(["COMPLETED","IN_PROGRESS","NO_SHOW"].includes(existing.status))throw new BookingValidationError("Esta cita no admite cancelación");
  if(existing.status==="CANCELLED")return {existing,updated:existing};
  const [link]=await tx.select({id:appointmentPaymentLinks.appointmentId}).from(appointmentPaymentLinks).where(eq(appointmentPaymentLinks.appointmentId,existing.id)).limit(1);
  if(link&&["PENDING","PAID"].includes(existing.depositStatus))throw new BookingValidationError("Anticipo vinculado: contacta a la barbería para conciliación");
  const at = new Date();
  const [updated]=await tx.update(appointments).set({status:"CANCELLED",updatedAt:at}).where(and(eq(appointments.id,existing.id),eq(appointments.tenantId,existing.tenantId))).returning();
  // After the appointment time a self-service cancellation is a missed visit: the voucher stays spent.
  if(canRestoreBookingVoucher(existing.status, existing.startsAt, at))await restoreBookingRedemptionsInTx(tx,{tenantId:existing.tenantId,appointmentId:existing.id,at});
  return {existing,updated};
 });
 if(existing.status!=="CANCELLED")await notifyWaitlistForFreedSlot({tenantId:existing.tenantId,barberId:existing.barberId,startsAt:existing.startsAt});
 return updated;
}
