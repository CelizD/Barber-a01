import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { appointments, auditLogs, barbers, barberSchedules, branches, clients, posSales, services, tenants, users, type UserRole } from "@/db/schema";
import { signSessionToken, verifySessionToken } from "@/lib/auth/jwt";
import { isSessionRevoked, recordUserSession } from "@/lib/auth/session";
import { GET as listAppointments } from "@/app/api/appointments/route";
import { PATCH as patchAppointment } from "@/app/api/appointments/[id]/route";
import { GET as getPayroll } from "@/app/api/payroll/route";
import { GET as listBarbers, POST as createBarber } from "@/app/api/barbers/route";
import { PATCH as patchBarber } from "@/app/api/barbers/[id]/route";
import { GET as getSchedule } from "@/app/api/barbers/[id]/schedule/route";
import { POST as createBlock } from "@/app/api/barbers/[id]/blocks/route";

const cookie = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => name === "vorantheus_session" && cookie.value ? { value: cookie.value } : undefined }) }));
const request = (method = "GET", body?: object) => new Request("https://example.test/api", { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const tenantIds: string[] = [];
const appointmentIds: string[] = [];
const staffIds: string[] = [];
async function shop() {
  const [row] = await db.insert(tenants).values({ slug: "f03-" + randomUUID(), name: "F03 test shop" }).returning();
  tenantIds.push(row.id);
  const [branch] = await db.insert(branches).values({ tenantId: row.id, name: "Test branch" }).returning();
  const [client] = await db.insert(clients).values({ tenantId: row.id, fullName: "Test client", phone: "+52" + randomUUID().replace(/[^0-9]/g,"").slice(0,10) }).returning();
  const [service] = await db.insert(services).values({ tenantId: row.id, name: "Test service", priceCents: 10000 }).returning();
  return { id: row.id, branch, client, service };
}
type Shop = Awaited<ReturnType<typeof shop>>;
async function user(tenantId: string | null, role: UserRole) {
  const email = "f03-" + randomUUID() + "@example.invalid";
  const [row] = await db.insert(users).values({ tenantId, role, email, fullName: "Test user", passwordHash: "fixture-only", totpEnabled: role === "SUPER_ADMIN", staffRole: role === "SUPER_ADMIN" ? "SUPPORT" : null }).returning();
  if (!tenantId) staffIds.push(row.id);
  const token = await signSessionToken({ sub: row.id, role, tenantId, email, fullName: row.fullName, twoFactorVerified: true });
  const session = (await verifySessionToken(token))!;
  await recordUserSession({ userId: row.id, jti: session.jti!, exp: session.exp });
  return { ...row, token, jti: session.jti! };
}
async function barber(shop: Shop, userId?: string) {
  const [row] = await db.insert(barbers).values({ tenantId: shop.id, branchId: shop.branch.id, userId, displayName: "Test barber" }).returning();
  return row;
}
async function appointment(shop: Shop, barberId: string, clientId = shop.client.id, offset = 0) {
  const begins = new Date(Date.UTC(2028, 0, 1, 12 + offset));
  const [row] = await db.insert(appointments).values({ tenantId: shop.id, barberId, clientId, serviceId: shop.service.id, startsAt: begins,
    endsAt: new Date(begins.getTime() + 45 * 60_000), priceCents: 10000, manageToken: randomUUID(), reviewToken: randomUUID() }).returning();
  appointmentIds.push(row.id);
  return row;
}

describe("F01.03 object-level authorization and tenant integrity", () => {
  let a: Shop, b: Shop;
  let owner: Awaited<ReturnType<typeof user>>, staff: Awaited<ReturnType<typeof user>>, first: Awaited<ReturnType<typeof user>>, second: Awaited<ReturnType<typeof user>>, orphan: Awaited<ReturnType<typeof user>>, external: Awaited<ReturnType<typeof user>>, reception: Awaited<ReturnType<typeof user>>;
  let firstBarber: Awaited<ReturnType<typeof barber>>, secondBarber: Awaited<ReturnType<typeof barber>>, externalBarber: Awaited<ReturnType<typeof barber>>;
  let own: Awaited<ReturnType<typeof appointment>>, peer: Awaited<ReturnType<typeof appointment>>, outside: Awaited<ReturnType<typeof appointment>>;

  beforeAll(async () => {
    a = await shop(); b = await shop();
    owner = await user(a.id, "OWNER"); staff = await user(null, "SUPER_ADMIN");
    first = await user(a.id, "BARBER"); second = await user(a.id, "BARBER"); orphan = await user(a.id, "BARBER"); external = await user(b.id, "BARBER"); reception = await user(a.id, "RECEPTIONIST");
    firstBarber = await barber(a, first.id); secondBarber = await barber(a, second.id); externalBarber = await barber(b, external.id);
    own = await appointment(a, firstBarber.id); peer = await appointment(a, secondBarber.id); outside = await appointment(b, externalBarber.id);
    await db.insert(barberSchedules).values({ tenantId: a.id, barberId: firstBarber.id, dayOfWeek: 1, startTime: "09:00", endTime: "18:00" });
    await db.insert(posSales).values([
      { tenantId: a.id, barberId: firstBarber.id, paymentMethod: "CASH", totalCents: 10000, serviceSubtotalCents: 10000, commissionCents: 4000 },
      { tenantId: a.id, barberId: secondBarber.id, paymentMethod: "CASH", totalCents: 20000, serviceSubtotalCents: 20000, commissionCents: 8000 },
    ]);
  });
  afterAll(async () => {
    for (const id of appointmentIds) await db.delete(appointments).where(eq(appointments.id, id));
    if (tenantIds.length) {
      await db.delete(auditLogs).where(inArray(auditLogs.tenantId, tenantIds));
      await db.delete(tenants).where(inArray(tenants.id, tenantIds));
    }
    for (const id of staffIds) await db.delete(users).where(eq(users.id, id));
  });

  it("lists only the current barber's appointments and rejects transversal Staff access", async () => {
    cookie.value = first.token;
    const response = await listAppointments();
    expect(response.status).toBe(200);
    expect((await response.json()).appointments.map((x: { id: string }) => x.id)).toEqual([own.id]);
    cookie.value = owner.token;
    const result = await listAppointments();
    expect((await result.json()).appointments.map((x: { id: string }) => x.id).sort()).toEqual([own.id, peer.id].sort());
    cookie.value = staff.token;
    expect((await listAppointments()).status).toBe(403);
  });

  it("rejects peer and foreign appointment mutations but allows its owner and reception", async () => {
    cookie.value = first.token;
    const update = (id: string) => patchAppointment(request("PATCH", { status: "IN_PROGRESS" }), context(id));
    expect((await update(peer.id)).status).toBe(404);
    expect((await update(outside.id)).status).toBe(404);
    expect((await update(own.id)).status).toBe(200);
    cookie.value = reception.token;
    expect((await update(peer.id)).status).toBe(200);
    expect((await update(outside.id)).status).toBe(404);
    const [foreign] = await db.select().from(appointments).where(eq(appointments.id, outside.id));
    expect(foreign.status).toBe("CONFIRMED");
  });

  it("rejects a cross-tenant client reference and cannot update a foreign appointment", async () => {
    await expect(appointment(a, firstBarber.id, b.client.id, 2))
      .rejects.toMatchObject({cause:{code:"23503",constraint:"appointments_tenant_client_fk"}});
    cookie.value = owner.token;
    const res = await patchAppointment(request("PATCH", { status: "COMPLETED" }), context(outside.id));
    expect(res.status).toBe(404);
    const [client] = await db.select().from(clients).where(eq(clients.id, b.client.id));
    expect(client.visitsCount).toBe(0);
  });

  it("restricts payroll to the assigned barber and fails closed for unlinked or ambiguous profiles", async () => {
    cookie.value = first.token;
    const payroll = await getPayroll(request());
    expect(payroll.status).toBe(200);
    const rows = (await payroll.json()).report.rows;
    expect(rows.map((x: { barberId: string }) => x.barberId)).toEqual([firstBarber.id]);
    expect(rows[0].commissionCents).toBe(4000);
    cookie.value = orphan.token;
    expect((await getPayroll(request())).status).toBe(403);
    expect((await listAppointments()).status).toBe(403);
    const duplicate = await barber(a, first.id);
    cookie.value = first.token;
    try {
      expect((await getPayroll(request())).status).toBe(403);
      expect((await listAppointments()).status).toBe(403);
    } finally { await db.delete(barbers).where(eq(barbers.id, duplicate.id)); }
    cookie.value = owner.token;
    expect((await (await getPayroll(request())).json()).report.rows.length).toBe(2);
  });

  it("rejects peer schedules and blocks, and resolves the active barber on the server", async () => {
    cookie.value = first.token;
    expect((await getSchedule(request(), context(firstBarber.id))).status).toBe(200);
    expect((await getSchedule(request(), context(secondBarber.id))).status).toBe(404);
    expect((await getSchedule(request(), context(externalBarber.id))).status).toBe(404);
    const block = request("POST", { startsAt: "2028-01-02T10:00:00.000Z", endsAt: "2028-01-02T11:00:00.000Z" });
    expect((await createBlock(block, context(secondBarber.id))).status).toBe(403);
    await db.update(barbers).set({ isActive: false }).where(eq(barbers.id, firstBarber.id));
    try { expect((await getPayroll(request())).status).toBe(403); }
    finally { await db.update(barbers).set({ isActive: true }).where(eq(barbers.id, firstBarber.id)); }
  });

  it("rejects cross-tenant branch assignments and invalid linked users", async () => {
    cookie.value = owner.token;
    expect((await createBarber(request("POST", { displayName: "Test new barber", specialty: "Corte", branchId: b.branch.id }))).status).toBe(404);
    expect((await patchBarber(request("PATCH", { branchId: b.branch.id }), context(firstBarber.id))).status).toBe(404);
    const corrupted = await barber(a, external.id);
    try {
      const roster = await (await listBarbers()).json();
      const row = roster.barbers.find((x: { id: string }) => x.id === corrupted.id);
      expect(row.email).toBeNull();
      expect(row.userId).toBeNull();
      expect((await patchBarber(request("PATCH", { newPassword: "test-not-real-password" }), context(corrupted.id))).status).toBe(409);
      const [current] = await db.select().from(users).where(eq(users.id, external.id));
      expect(current.passwordHash).toBe(external.passwordHash);
      expect(await isSessionRevoked(external.jti)).toBe(false);
    } finally { await db.delete(barbers).where(eq(barbers.id, corrupted.id)); }
    const wrongRole = await barber(a, owner.id);
    try {
      expect((await patchBarber(request("PATCH", { isActive: false }), context(wrongRole.id))).status).toBe(409);
      const [current] = await db.select().from(users).where(eq(users.id, owner.id));
      expect(current.isActive).toBe(true);
    } finally { await db.delete(barbers).where(eq(barbers.id, wrongRole.id)); }
  });

  it("revokes registered sessions when an owner resets an in-tenant barber password", async () => {
    cookie.value = owner.token;
    const changed = await patchBarber(request("PATCH", { newPassword: "test-only-reset-password" }), context(secondBarber.id));
    expect(changed.status).toBe(200);
    expect(changed.headers.get("cache-control")).toBe("no-store");
    expect(await isSessionRevoked(second.jti)).toBe(true);
    cookie.value = second.token;
    expect((await getPayroll(request())).status).toBe(401);
  });
});
