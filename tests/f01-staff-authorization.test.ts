import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { tenants, users, userSessions, revokedSessions, saasSupportTickets, saasTicketMessages, type StaffRole } from "@/db/schema";
import { signSessionToken, verifySessionToken, type SessionPayload } from "@/lib/auth/jwt";
import { recordUserSession, isSessionRevoked, isImpersonationCurrent, revokeSessionToken } from "@/lib/auth/session";
import { hasStaffPermission, permissionForStaffReport, resolveStaffRole } from "@/lib/security/staff-permissions";
import { GET as getBilling } from "@/app/api/admin/billing/route";
import { PATCH as patchSettings } from "@/app/api/admin/settings/route";
import { PATCH as patchTenant } from "@/app/api/admin/tenants/[id]/route";
import { GET as getAdminTickets, POST as createAdminTicket, PATCH as patchAdminTicket } from "@/app/api/admin/tickets/route";
import { GET as exportReport } from "@/app/api/admin/reports/export/route";
import { DELETE as deleteSession, PATCH as patchSession } from "@/app/api/admin/sessions/route";
import { POST as startSupport, DELETE as endSupport } from "@/app/api/admin/impersonate/route";
import { GET as getOwnerMessages } from "@/app/api/support/tickets/[id]/messages/route";

const cookie = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => name === "vorantheus_session" && cookie.value ? { value: cookie.value } : undefined }) }));

const userIds: string[] = [];
const tenantIds: string[] = [];
const jtis: string[] = [];

async function makeTenant() {
  const [row] = await db.insert(tenants).values({ slug: "f02-" + randomUUID(), name: "F02 tenant" }).returning({ id: tenants.id });
  tenantIds.push(row.id);
  return row.id;
}

async function makeUser(staffRole: StaffRole | null, tenantId: string | null, role: "OWNER" | "SUPER_ADMIN") {
  const email = `f02-${randomUUID()}@example.invalid`;
  const [row] = await db.insert(users).values({ tenantId, role, staffRole, email, fullName: "F02 user", passwordHash: "not-a-login-password", totpEnabled: role === "SUPER_ADMIN" }).returning({ id: users.id });
  userIds.push(row.id);
  const token = await signSessionToken({ sub: row.id, role, tenantId, email, fullName: "F02 user", twoFactorVerified: true });
  const session = (await verifySessionToken(token))!;
  jtis.push(session.jti!);
  await recordUserSession({ userId: row.id, jti: session.jti!, exp: session.exp });
  return { token, session };
}
const request = (method: string, body?: object) => new Request("https://example.test/api", { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
const context = (id: string) => ({ params: Promise.resolve({ id }) });

afterAll(async () => {
  for (const jti of jtis) await db.delete(revokedSessions).where(eq(revokedSessions.jti, jti));
  for (const id of userIds) await db.delete(users).where(eq(users.id, id));
  for (const id of tenantIds) await db.delete(tenants).where(eq(tenants.id, id));
});

describe("F01.02 explicit Staff permissions and tenant isolation", () => {
  it("fails closed for missing and unknown Staff roles or export datasets", () => {
    expect(resolveStaffRole(null)).toBeNull();
    expect(resolveStaffRole("invalid")).toBeNull();
    expect(resolveStaffRole("constructor")).toBeNull();
    expect(permissionForStaffReport("audit")).toBe("audit:read");
    expect(permissionForStaffReport("invoices")).toBe("billing:read");
    expect(permissionForStaffReport("constructor")).toBeNull();
    expect(hasStaffPermission("SUPPORT", "billing:write")).toBe(false);
    expect(hasStaffPermission("SUPPORT", "support:write")).toBe(true);
  });

  it("denies a Staff operator without an explicit staff_role", async () => {
    const operator = await makeUser(null, null, "SUPER_ADMIN");
    cookie.value = operator.token;
    expect((await getBilling()).status).toBe(403);
  });

  it("denies billing, settings, tenant mutations and audit exports to support", async () => {
    const operator = await makeUser("SUPPORT", null, "SUPER_ADMIN");
    cookie.value = operator.token;
    expect((await getBilling()).status).toBe(403);
    expect((await patchSettings(request("PATCH", {}))).status).toBe(403);
    expect((await patchTenant(request("PATCH", {}), context(randomUUID()))).status).toBe(403);
    expect((await exportReport(new Request("https://staff.example.test/api?dataset=audit"))).status).toBe(403);
    expect((await getAdminTickets()).status).toBe(200);
  });

  it("denies ticket reads and writes to a billing-only operator", async () => {
    const operator = await makeUser("BILLING", null, "SUPER_ADMIN");
    cookie.value = operator.token;
    expect((await getAdminTickets()).status).toBe(403);
    expect((await createAdminTicket(request("POST", {}))).status).toBe(403);
    expect((await patchAdminTicket(request("PATCH", {}))).status).toBe(403);
    expect((await exportReport(new Request("https://staff.example.test/api?dataset=tickets"))).status).toBe(403);
    expect((await getBilling()).status).toBe(200);
  });

  it("prevents operators from trusting or revoking another user's session", async () => {
    const a = await makeUser("SUPPORT", null, "SUPER_ADMIN");
    const b = await makeUser("ADMIN", null, "SUPER_ADMIN");
    const [other] = await db.select().from(userSessions).where(eq(userSessions.jti, b.session.jti!)).limit(1);
    cookie.value = a.token;
    expect((await deleteSession(request("DELETE", { mode: "single", jti: b.session.jti }))).status).toBe(404);
    expect((await patchSession(request("PATCH", { id: other.id, isTrusted: !other.isTrusted }))).status).toBe(404);
    expect(await isSessionRevoked(b.session.jti!)).toBe(false);
    const [after] = await db.select().from(userSessions).where(eq(userSessions.id, other.id)).limit(1);
    expect(after.isTrusted).toBe(other.isTrusted);
  });

  it("keeps notes internal and refuses another barbería's ticket", async () => {
    const tenantA = await makeTenant();
    const tenantB = await makeTenant();
    const a = await makeUser(null, tenantA, "OWNER");
    const b = await makeUser(null, tenantB, "OWNER");
    const [ticket] = await db.insert(saasSupportTickets).values({ tenantId: tenantA, createdByUserId: a.session.sub, subject: "F02 test" }).returning();
    await db.insert(saasTicketMessages).values([
      { ticketId: ticket.id, body: "Public reply", senderRole: "STAFF", isInternalNote: false },
      { ticketId: ticket.id, body: "Internal note", senderRole: "STAFF", isInternalNote: true },
    ]);
    cookie.value = b.token;
    expect((await getOwnerMessages(request("GET"), context(ticket.id))).status).toBe(404);
    cookie.value = a.token;
    const response = await getOwnerMessages(request("GET"), context(ticket.id));
    expect(response.status).toBe(200);
    expect((await response.json()).messages.map((message: { body: string }) => message.body)).toEqual(["Public reply"]);
  });

  it("only allows supported roles to start temporary access to an active owner", async () => {
    const tenantId = await makeTenant();
    await makeUser(null, tenantId, "OWNER");
    const billing = await makeUser("BILLING", null, "SUPER_ADMIN");
    cookie.value = billing.token;
    expect((await startSupport(request("POST", { tenantId }))).status).toBe(403);
    const support = await makeUser("SUPPORT", null, "SUPER_ADMIN");
    cookie.value = support.token;
    await db.update(tenants).set({ status: "SUSPENDED" }).where(eq(tenants.id, tenantId));
    expect((await startSupport(request("POST", { tenantId }))).status).toBe(404);
    await db.update(tenants).set({ status: "ACTIVE" }).where(eq(tenants.id, tenantId));
    const result = await startSupport(request("POST", { tenantId }));
    expect(result.status).toBe(200);
    const issued = result.cookies.get("vorantheus_session")?.value;
    expect(issued).toBeTruthy();
    const child = (await verifySessionToken(issued!))!;
    jtis.push(child.jti!);
    expect(child.role).toBe("OWNER");
    expect(child.impersonatedByAdminJti).toBe(support.session.jti);
    expect(child.exp! - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(1800);
    expect(await isImpersonationCurrent(child)).toBe(true);
    cookie.value = issued!;
    const end = await endSupport();
    expect(end.status).toBe(200);
    expect((await end.json()).redirectTo).toBe("/login");
    expect(end.cookies.get("vorantheus_session")?.value).toBe("");
    expect(await isSessionRevoked(child.jti!)).toBe(true);
  });

  it("does not replace a Staff-domain cookie with an unusable owner session", async () => {
    const support = await makeUser("SUPPORT", null, "SUPER_ADMIN");
    cookie.value = support.token;
    const res = await startSupport(new Request("https://staff.example.test/api", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tenantId: randomUUID() }) }));
    expect(res.status).toBe(409);
    expect(res.cookies.get("vorantheus_session")).toBeUndefined();
  });

  it("invalidates assisted access when permission or parent session is revoked", async () => {
    const owner = await makeUser(null, await makeTenant(), "OWNER");
    const support = await makeUser("SUPPORT", null, "SUPER_ADMIN");
    const child: SessionPayload = { ...owner.session, jti: randomUUID(), exp: Math.floor(Date.now() / 1000) + 600, impersonatedByAdminId: support.session.sub, impersonatedByAdminJti: support.session.jti };
    expect(await isImpersonationCurrent(child)).toBe(true);
    await db.update(users).set({ staffRole: "SALES" }).where(eq(users.id, support.session.sub));
    expect(await isImpersonationCurrent(child)).toBe(false);
    await db.update(users).set({ staffRole: "SUPPORT" }).where(eq(users.id, support.session.sub));
    await revokeSessionToken({ jti: support.session.jti!, userId: support.session.sub, exp: support.session.exp });
    expect(await isImpersonationCurrent(child)).toBe(false);
    expect(await isImpersonationCurrent({ ...child, impersonatedByAdminJti: null })).toBe(false);
  });
});
