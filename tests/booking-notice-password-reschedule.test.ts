import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { appointments, barbers, barberServices, clients, notificationLogs, services, tenants } from "@/db/schema";
import { createPublicBooking, rescheduleBookingByToken } from "@/modules/booking/service";
import { getBarberAvailabilityForDate } from "@/modules/booking/availability";
import { POST as clientSignup } from "@/app/api/public/client-signup/route";

const phone = "5588854321";
const appointmentIds: string[] = [];
let tenant: typeof tenants.$inferSelect;
let barber: typeof barbers.$inferSelect;
let service: typeof services.$inferSelect;
let dayOffset = 130;

async function nextSlot() {
  while (dayOffset < 200) {
    const dateYmd = new Date(Date.now() + dayOffset++ * 86_400_000).toISOString().slice(0, 10);
    const [slot] = await getBarberAvailabilityForDate({ tenantId: tenant.id, barberId: barber.id, dateYmd, durationMinutes: 90 });
    if (slot) return slot.startsAt;
  }
  throw new Error("sin horarios");
}

async function book() {
  const { appointment } = await createPublicBooking({
    tenantSlug: tenant.slug, barberId: barber.id, serviceId: service.id,
    startsAtIso: await nextSlot(), clientName: "Prueba aviso", clientPhone: phone,
  });
  appointmentIds.push(appointment.id);
  const logs = await db.select().from(notificationLogs).where(eq(notificationLogs.appointmentId, appointment.id));
  return { appointment, templates: logs.map((l) => l.template), payload: logs[0].payloadJson as Record<string, unknown> };
}

describe("booking notices, reschedule and password length", () => {
  beforeAll(async () => {
    [tenant] = await db.select().from(tenants).where(eq(tenants.slug, "vorantheus-club"));
    [barber] = await db.select().from(barbers).where(and(eq(barbers.tenantId, tenant.id), eq(barbers.isActive, true)));
    const [link] = await db.select().from(barberServices).where(eq(barberServices.barberId, barber.id));
    [service] = await db.select().from(services).where(eq(services.id, link.serviceId));
  });

  afterAll(async () => {
    await db.update(tenants).set({ depositRequired: tenant.depositRequired, depositPercent: tenant.depositPercent })
      .where(eq(tenants.id, tenant.id));
    await db.update(barbers).set({ isActive: true }).where(eq(barbers.id, barber.id));
    if (appointmentIds.length) await db.delete(appointments).where(inArray(appointments.id, appointmentIds));
    await db.delete(clients).where(and(eq(clients.tenantId, tenant.id), eq(clients.phone, phone)));
  });

  it("does not announce a confirmation while the deposit is unpaid", async () => {
    await db.update(tenants).set({ depositRequired: true, depositPercent: 50 }).where(eq(tenants.id, tenant.id));
    const pending = await book();
    expect(pending.templates).toContain("booking_pending");
    expect(pending.templates).not.toContain("booking_confirmed");
    expect(pending.payload.depositAmount).toBeTruthy();

    await db.update(tenants).set({ depositRequired: false }).where(eq(tenants.id, tenant.id));
    const confirmed = await book();
    expect(confirmed.templates).toContain("booking_confirmed");
    expect(confirmed.templates).not.toContain("booking_pending");
  });

  it("refuses to reschedule with an inactive barber", async () => {
    await db.update(tenants).set({ depositRequired: false }).where(eq(tenants.id, tenant.id));
    const { appointment } = await book();
    const newStartsAtIso = await nextSlot();
    await db.update(barbers).set({ isActive: false }).where(eq(barbers.id, barber.id));
    await expect(rescheduleBookingByToken({ manageToken: appointment.manageToken, newStartsAtIso }))
      .rejects.toThrow("Este barbero ya no está disponible");
    await db.update(barbers).set({ isActive: true }).where(eq(barbers.id, barber.id));
    await expect(rescheduleBookingByToken({ manageToken: appointment.manageToken, newStartsAtIso }))
      .resolves.toBeTruthy();
  });

  it("rejects a client signup password shorter than 10 characters", async () => {
    const response = await clientSignup(new Request("http://localhost:3000/api/public/client-signup", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" },
      body: JSON.stringify({ fullName: "Prueba corta", email: "clave-corta@example.test", password: "Abc12345!" }),
    }));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain("10 caracteres");
  });
});
