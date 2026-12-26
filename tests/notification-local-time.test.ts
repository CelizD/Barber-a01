import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationLogs, services, tenants, waitlistEntries, barbers } from "@/db/schema";
import { formatAppointmentDateTime, formatAppointmentTime } from "@/lib/format";
import { sendBookingConfirmationNotifications } from "@/lib/integrations/notifications";
import { matchesTimeWindow, notifyWaitlistForFreedSlot } from "@/modules/waitlist/service";

const tenantIds: string[] = [];
async function shop(timezone: string) {
  const [tenant] = await db.insert(tenants).values({ name: "Hora QA", slug: "hora-" + randomUUID(), timezone }).returning();
  tenantIds.push(tenant.id);
  return tenant;
}
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
afterAll(async () => { for (const id of tenantIds) await db.delete(tenants).where(eq(tenants.id, id)); });

describe("customer notices use the barbershop's local time", () => {
  it("formats per time zone and survives an invalid one", () => {
    const at = new Date("2026-12-29T00:30:00.000Z");
    expect(formatAppointmentDateTime(at, "America/Mexico_City")).toMatch(/lunes.*28 de diciembre.*6:30/);
    expect(formatAppointmentTime(at, "America/Tijuana")).toMatch(/^4:30/);
    expect(formatAppointmentTime(at, "Not/AZone")).toMatch(/^6:30/);
  });

  it("sends the local time by email and keeps the exact instant in the log", async () => {
    const tenant = await shop("America/Tijuana");
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("NOTIFICATIONS_MODE", "live"); vi.stubEnv("RESEND_API_KEY", "test-key");
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "test"); vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "1");
    await sendBookingConfirmationNotifications({
      tenantId: tenant.id, tenantName: tenant.name, appointmentId: null as never, clientName: "Ana", clientPhone: "+525500000000",
      clientEmail: "ana@example.invalid", barberName: "Leo", serviceName: "Corte", startsAtIso: "2026-12-28T18:00:00.000Z",
      timeZone: tenant.timezone, locale: tenant.locale, manageUrl: "https://example.invalid/x",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      expect(String(init.body)).toMatch(/28 de diciembre.*10:00/);
      expect(String(init.body)).not.toContain("T18:00");
    }
    const logs = await db.select().from(notificationLogs).where(eq(notificationLogs.tenantId, tenant.id));
    expect(logs.map((l) => (l.payloadJson as { startsAt: string }).startsAt)).toEqual(Array(2).fill("2026-12-28T18:00:00.000Z"));
  });

  it("matches the window on the local clock", () => {
    const evening = new Date("2027-08-11T00:30:00.000Z"); // 18:30 in Mexico City
    expect(matchesTimeWindow(evening, "EVENING", "America/Mexico_City")).toBe(true);
    expect(matchesTimeWindow(evening, "MORNING", "America/Mexico_City")).toBe(false);
    const morning = new Date("2027-08-10T16:00:00.000Z"); // 10:00 in Mexico City
    expect(matchesTimeWindow(morning, "MORNING", "America/Mexico_City")).toBe(true);
    expect(matchesTimeWindow(morning, "AFTERNOON", "America/Mexico_City")).toBe(false);
  });

  it("alerts only the client whose local date and window match an evening slot", async () => {
    const tenant = await shop("America/Mexico_City");
    const [service] = await db.insert(services).values({ tenantId: tenant.id, name: "Corte", priceCents: 10000, durationMinutes: 30 }).returning();
    const [barber] = await db.insert(barbers).values({ tenantId: tenant.id, displayName: "Leo" }).returning();
    const entry = (clientName: string, desiredDate: string, preferredTimeWindow: "MORNING" | "EVENING") =>
      ({ tenantId: tenant.id, serviceId: service.id, clientName, clientPhone: "+525500000001", desiredDate, preferredTimeWindow });
    await db.insert(waitlistEntries).values([
      entry("correcto", "2027-08-10", "EVENING"), entry("otra-ventana", "2027-08-10", "MORNING"), entry("dia-utc", "2027-08-11", "EVENING"),
    ]);
    const result = await notifyWaitlistForFreedSlot({ tenantId: tenant.id, barberId: barber.id, startsAt: new Date("2027-08-11T00:30:00.000Z") });
    expect(result.notifiedCount).toBe(1);
    const rows = await db.select().from(waitlistEntries).where(eq(waitlistEntries.tenantId, tenant.id));
    expect(rows.filter((r) => r.status === "NOTIFIED").map((r) => r.clientName)).toEqual(["correcto"]);
    const [log] = await db.select().from(notificationLogs).where(eq(notificationLogs.tenantId, tenant.id));
    expect(String((log.payloadJson as { message: string }).message)).toMatch(/10 de agosto.*6:30/);
  });
});
