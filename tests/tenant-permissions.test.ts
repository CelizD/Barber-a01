import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, tenants, users, type UserRole } from "@/db/schema";
import { signRecordedSession as signSessionToken } from "./helpers/recorded-session";
import { requireRole } from "@/lib/auth/session";
import { defaultTenantPermissions, effectiveTenantPermissions, toggleTenantPermission, validateTenantPermissions } from "@/lib/security/tenant-permissions";
import { GET as getPermissions, PATCH as patchPermissions } from "@/app/api/team/permissions/route";
import { GET as getAudit } from "@/app/api/tenant/audit-logs/route";
import { GET as listClients } from "@/app/api/clients/route";
import { POST as createReceptionist } from "@/app/api/team/receptionists/route";
import { POST as createBarber } from "@/app/api/barbers/route";

const cookie = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => cookie.value ? { value: cookie.value } : undefined }) }));
const request = (body: object, method = "PATCH", origin = "https://example.test") => new Request("https://example.test/api", { method, headers: { "Content-Type": "application/json", origin }, body: JSON.stringify(body) });
async function shop() {
  return (await db.insert(tenants).values({ slug: "permissions-" + randomUUID(), name: "Test" }).returning())[0].id;
}
async function account(tenantId: string, role: UserRole) {
  const email = randomUUID() + "@example.invalid";
  const [row] = await db.insert(users).values({ tenantId, role, email, fullName: "Fixture", passwordHash: "fixture-only" }).returning();
  return { ...row, token: await signSessionToken({ sub: row.id, tenantId, role, email, fullName: row.fullName, twoFactorVerified: true }) };
}
describe("F02.04 tenant capabilities", () => {
  let a: string, b: string;
  let owner: Awaited<ReturnType<typeof account>>, receptionist: Awaited<ReturnType<typeof account>>, barber: Awaited<ReturnType<typeof account>>, foreign: Awaited<ReturnType<typeof account>>;
  beforeAll(async () => {
    a = await shop(); b = await shop();
    owner = await account(a, "OWNER"); receptionist = await account(a, "RECEPTIONIST"); barber = await account(a, "BARBER"); foreign = await account(b, "RECEPTIONIST");
  });
  afterAll(async () => {
    for (const id of [a,b]) if (id) { await db.delete(auditLogs).where(eq(auditLogs.tenantId,id)); await db.delete(tenants).where(eq(tenants.id,id)); }
  });
  it("keeps legacy defaults, rejects corrupt and elevated grants, enforces dependency consistency", () => {
    expect(effectiveTenantPermissions("BARBER", null)).toEqual(defaultTenantPermissions("BARBER"));
    expect(effectiveTenantPermissions("BARBER", ["pos"])).toEqual([]);
    expect(effectiveTenantPermissions("RECEPTIONIST", [])).toEqual([]);
    expect(validateTenantPermissions("RECEPTIONIST", ["pos"])).toBe(false);
    const pos = toggleTenantPermission("RECEPTIONIST", [], "pos");
    expect(validateTenantPermissions("RECEPTIONIST", pos)).toBe(true);
    expect(toggleTenantPermission("RECEPTIONIST", pos, "clients")).not.toContain("pos");
    expect(validateTenantPermissions("BARBER", ["agenda","agenda"])).toBe(false);
    expect(validateTenantPermissions("RECEPTIONIST", ["owner"])).toBe(false);
  });
  it("lists only employees of the owner and never credentials", async () => {
    cookie.value = owner.token;
    const res = await getPermissions(); expect(res.status).toBe(200);
    const { employees } = await res.json();
    expect(employees.map((e: { id: string }) => e.id).sort()).toEqual([receptionist.id, barber.id].sort());
    expect(JSON.stringify(employees)).not.toContain("passwordHash");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect((await patchPermissions(request({ id: foreign.id, permissions: [] }))).status).toBe(404);
    expect((await patchPermissions(request({ id: owner.id, permissions: [] }))).status).toBe(404);
    expect((await patchPermissions(request({ id: barber.id, permissions: ["pos"] }))).status).toBe(400);
    expect((await patchPermissions(request({ id: barber.id, permissions: [] }, "PATCH", "https://evil.example"))).status).toBe(403);
  });
  it("enforces changes immediately using the same signed session and audits only scoped descriptors", async () => {
    cookie.value = receptionist.token; expect((await listClients(new Request("https://example.test/api/clients"))).status).toBe(200);
    expect((await getPermissions()).status).toBe(403);
    expect((await getAudit(new Request("https://example.test/api"))).status).toBe(403);
    expect((await patchPermissions(request({ id: receptionist.id, permissions: [] }))).status).toBe(403);
    cookie.value = owner.token;
    expect((await patchPermissions(request({ id: receptionist.id, permissions: ["agenda"] }))).status).toBe(200);
    cookie.value = receptionist.token;
    expect((await listClients(new Request("https://example.test/api/clients"))).status).toBe(403);
    expect("session" in await requireRole(["RECEPTIONIST"], "agenda")).toBe(true);
    expect("error" in await requireRole(["RECEPTIONIST"])).toBe(true);
    cookie.value = owner.token;
    expect((await patchPermissions(request({ id: receptionist.id, permissions: [] }))).status).toBe(200);
    cookie.value = receptionist.token;
    expect("error" in await requireRole(["RECEPTIONIST"], "agenda")).toBe(true);
    const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.tenantId, a), eq(auditLogs.action, "EMPLOYEE_PERMISSIONS_UPDATED")));
    expect(log.actorUserId).toBe(owner.id);
    expect(log.entityId).toBe(receptionist.id);
    cookie.value = owner.token;
    const { logs } = await (await getAudit(new Request("https://example.test/api?action=EMPLOYEE_PERMISSIONS_UPDATED"))).json();
    expect(logs).toHaveLength(2); expect(logs[0].changes).toBeTruthy(); expect(logs[0]).not.toHaveProperty("metadata");
  });
  it("accepts explicit zero grants on creation, rejects grants outside role ceiling", async () => {
    cookie.value = owner.token;
    const email = randomUUID() + "@example.invalid";
    expect((await createReceptionist(request({ fullName: "Reception test", email, permissions: ["earnings"] }, "POST"))).status).toBe(400);
    const res = await createReceptionist(request({ fullName: "Reception test", email, permissions: [] }, "POST"));
    expect(res.status).toBe(201);
    const [r] = await db.select().from(users).where(eq(users.email,email)); expect(r.tenantPermissionsJson).toEqual([]);
    const barberEmail = randomUUID() + "@example.invalid";
    expect((await createBarber(request({ displayName: "Barber test", specialty: "Fade", email: barberEmail, permissions: ["pos"] }, "POST"))).status).toBe(400);
    const br = await createBarber(request({ displayName: "Barber test", specialty: "Fade", email: barberEmail, permissions: ["agenda"] }, "POST"));
    expect(br.status).toBe(201);
    const [u] = await db.select().from(users).where(eq(users.email,barberEmail)); expect(u.tenantPermissionsJson).toEqual(["agenda"]);
  });
  it("paginates without duplicates even when event timestamps share milliseconds and never exposes raw metadata", async () => {
    cookie.value = owner.token;
    await db.insert(auditLogs).values(Array.from({ length: 103 }, (_, i) => ({ tenantId: a, action: "TEST_AUDIT_PAGE", entityType: "test", entityId: String(i), actorUserId: owner.id, createdAt: new Date("2026-01-01T00:00:00Z"), metadataJson: { secret: "not-for-display" }, ipAddress: "127.0.0.1" })));
    await db.insert(auditLogs).values({ tenantId: b, action: "TEST_AUDIT_PAGE", entityType: "test", entityId: "OTHER" });
    const url = "https://example.test/api?action=TEST_AUDIT_PAGE";
    const first = await (await getAudit(new Request(url))).json(); expect(first.logs).toHaveLength(100); expect(first.nextCursor).toBeTruthy();
    const second = await (await getAudit(new Request(url + "&cursor=" + first.nextCursor))).json(); expect(second.logs).toHaveLength(3);
    const combined = [...first.logs,...second.logs]; expect(new Set(combined.map(l => l.id)).size).toBe(103);
    expect(JSON.stringify(combined)).not.toContain("not-for-display"); expect(JSON.stringify(combined)).not.toContain("OTHER"); expect(JSON.stringify(combined)).not.toContain("127.0.0.1");
  });
});
