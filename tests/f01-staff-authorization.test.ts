import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { tenants, users, userSessions, revokedSessions, saasSupportTickets, saasTicketMessages, auditLogs, type StaffRole } from "@/db/schema";
import { signSessionToken, verifySessionToken, type SessionPayload } from "@/lib/auth/jwt";
import { recordUserSession, isSessionRevoked, isImpersonationCurrent, revokeSessionToken } from "@/lib/auth/session";
import { hasStaffPermission, permissionForStaffReport, resolveStaffRole } from "@/lib/security/staff-permissions";
import { GET as getOwnerLoyalty } from "@/app/api/marketing/loyalty/analytics/route";
import { GET as getStaffLoyalty } from "@/app/api/admin/loyalty/route";
import { GET as getBilling } from "@/app/api/admin/billing/route";
import { PATCH as patchSettings } from "@/app/api/admin/settings/route";
import { PATCH as patchTenant } from "@/app/api/admin/tenants/[id]/route";
import { GET as getAdminTickets, POST as createAdminTicket, PATCH as patchAdminTicket } from "@/app/api/admin/tickets/route";
import { GET as exportReport } from "@/app/api/admin/reports/export/route";
import { DELETE as deleteSession, PATCH as patchSession } from "@/app/api/admin/sessions/route";
import { POST as startSupport } from "@/app/api/admin/impersonate/route";
import { POST as exchangeSupport, OPTIONS as preflightSupport } from "@/app/api/auth/support/handoff/route";
import { POST as endSupport } from "@/app/api/auth/support/exit/route";
import { isSupportMutationBlocked } from "@/lib/security/support-policy";
import { issueHandoff, supportOrigins } from "@/lib/security/support-handoff";
import { GET as getOwnerActivity } from "@/app/api/support/tickets/activity/route";
import { GET as getStaffActivity } from "@/app/api/admin/tickets/activity/route";
import { PATCH as replyOwner, POST as createOwnerTicket } from "@/app/api/support/tickets/route";
import { POST as replyStaff } from "@/app/api/admin/tickets/[id]/messages/route";
import { GET as getOwnerMessages } from "@/app/api/support/tickets/[id]/messages/route";

const cookie = vi.hoisted(() => ({ value: "", proof: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => name === "vorantheus_session" && cookie.value ? { value: cookie.value } : name === "vorantheus_session_proof" && cookie.proof ? { value: cookie.proof } : undefined }) }));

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
const staffOrigin = "https://staff.example.test";
const saasOrigin = "https://saas.example.test";
const supportRequest = (destination: string, source: string, body?: object) => new Request(destination + "/api", {
  method: "POST", headers: { Origin: source, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
});
const verifier = randomBytes(32).toString("base64url");
const codeChallenge = createHash("sha256").update(verifier).digest("base64url");
const startRequest = (tenantId: string) => supportRequest(staffOrigin, staffOrigin, { tenantId, codeChallenge });
const exchangeRequest = (grant: string, proof = verifier) => supportRequest(saasOrigin, staffOrigin, { grant, verifier: proof });
beforeEach(() => {
  cookie.value = ""; cookie.proof = "";
  vi.stubEnv("STAFF_APP_HOST", "staff.example.test");
  vi.stubEnv("SAAS_APP_HOST", "saas.example.test");
});
afterEach(() => vi.unstubAllEnvs());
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

  it("only permits authorized operators to start a handoff to an active owner", async () => {
    const tenantId = await makeTenant();
    await makeUser(null, tenantId, "OWNER");
    const billing = await makeUser("BILLING", null, "SUPER_ADMIN");
    cookie.value = billing.token;
    expect((await startSupport(startRequest(tenantId))).status).toBe(403);
    const support = await makeUser("SUPPORT", null, "SUPER_ADMIN");
    cookie.value = support.token;
    await db.update(tenants).set({ status: "SUSPENDED" }).where(eq(tenants.id, tenantId));
    expect((await startSupport(startRequest(tenantId))).status).toBe(404);
    await db.update(tenants).set({ status: "ACTIVE" }).where(eq(tenants.id, tenantId));
    const result = await startSupport(startRequest(tenantId));
    expect(result.status).toBe(200);
    expect(result.cookies.get("vorantheus_session")).toBeUndefined();
    const { grant, exchangeUrl } = await result.json();
    expect(exchangeUrl).toBe(saasOrigin + "/api/auth/support/handoff");
    expect(await verifySessionToken(grant)).toBeNull();
    cookie.value = ""; cookie.proof = "";
    expect((await exchangeSupport(exchangeRequest(grant, randomBytes(32).toString("base64url")))).status).toBe(403);
    const [first, second] = await Promise.all([exchangeSupport(exchangeRequest(grant)), exchangeSupport(exchangeRequest(grant))]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const exchanged = first.status === 200 ? first : second;
    expect(exchanged.headers.get("access-control-allow-origin")).toBe(staffOrigin);
    expect(exchanged.headers.get("access-control-allow-credentials")).toBe("true");
    const setCookie = exchanged.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=lax/i);
    expect(setCookie).not.toMatch(/domain=/i);
    const issued = exchanged.cookies.get("vorantheus_session")?.value;
    const child = (await verifySessionToken(issued!))!;
    jtis.push(child.jti!);
    expect(child.role).toBe("OWNER");
    expect(child.tenantId).toBe(tenantId);
    expect(child.impersonatedByAdminJti).toBe(support.session.jti);
    expect(child.exp! - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(1800);
    expect(await isImpersonationCurrent(child)).toBe(true);
    expect((await exchangeSupport(exchangeRequest(grant))).status).toBe(409);
    expect(isSupportMutationBlocked(issued!, "PATCH", "/api/users")).toBe(true);
    expect(isSupportMutationBlocked(issued!, "POST", "/api/auth/support/exit")).toBe(false);
    expect(isSupportMutationBlocked(issued!, "GET", "/dashboard/owner")).toBe(false);
    expect(isSupportMutationBlocked(support.token, "POST", "/api/admin/tickets")).toBe(false);
    cookie.value = issued!; cookie.proof = exchanged.cookies.get("vorantheus_session_proof")!.value;
    expect((await getOwnerLoyalty(new Request(saasOrigin + "/api/marketing/loyalty/analytics?format=csv"))).status).toBe(403);
    expect((await getStaffLoyalty(new Request(saasOrigin + "/api/admin/loyalty"))).status).toBe(403);
    expect((await endSupport(supportRequest(saasOrigin, staffOrigin))).status).toBe(403);
    const end = await endSupport(supportRequest(saasOrigin, saasOrigin));
    expect(end.status).toBe(200);
    expect((await end.json()).redirectTo).toBe(staffOrigin + "/dashboard/admin");
    expect(end.cookies.get("vorantheus_session")?.value).toBe("");
    expect(await isSessionRevoked(child.jti!)).toBe(true);
    expect(await isSessionRevoked(support.session.jti!)).toBe(false);
  });

  it("fails closed on missing configuration, unexpected origins and CORS preflight", async () => {
    const support = await makeUser("SUPPORT", null, "SUPER_ADMIN");
    cookie.value = support.token;
    expect((await startSupport(supportRequest(staffOrigin, "https://evil.example.test", { tenantId: randomUUID(), codeChallenge }))).status).toBe(403);
    expect((await startSupport(supportRequest(saasOrigin, staffOrigin, { tenantId: randomUUID(), codeChallenge }))).status).toBe(403);
    const preflight = (origin: string) => new Request(saasOrigin + "/api", { method: "OPTIONS", headers: {
      Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type",
    } });
    const allowed = await preflightSupport(preflight(staffOrigin));
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(staffOrigin);
    const denied = await preflightSupport(preflight("https://evil.example.test"));
    expect(denied.status).toBe(403);
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
    expect((await exchangeSupport(supportRequest(saasOrigin, "https://evil.example.test", {}))).status).toBe(403);
    vi.stubEnv("SAAS_APP_HOST", "");
    expect((await startSupport(startRequest(randomUUID()))).status).toBe(503);
  });

  it("preserves existing owner cookies, rejects expired grants and rechecks parent permission", async () => {
    const tenantId = await makeTenant();
    const owner = await makeUser(null, tenantId, "OWNER");
    const support = await makeUser("SUPPORT", null, "SUPER_ADMIN");
    cookie.value = support.token;
    const start = await startSupport(startRequest(tenantId));
    expect(start.status).toBe(200);
    const { grant } = await start.json();
    cookie.value = owner.token;
    const conflict = await exchangeSupport(exchangeRequest(grant));
    expect(conflict.status).toBe(409);
    expect(conflict.cookies.get("vorantheus_session")).toBeUndefined();
    expect((await endSupport(supportRequest(saasOrigin, saasOrigin))).status).toBe(400);
    expect(await isSessionRevoked(owner.session.jti!)).toBe(false);
    cookie.value = ""; cookie.proof = "";
    const expired = await issueHandoff({ sub: support.session.sub, ownerId: owner.session.sub, tenantId,
      parentJti: support.session.jti!, parentExp: support.session.exp!, codeChallenge,
    }, supportOrigins()!, Math.floor(Date.now() / 1000) - 10);
    expect((await exchangeSupport(exchangeRequest(expired))).status).toBe(403);
    await db.update(users).set({ staffRole: "BILLING" }).where(eq(users.id, support.session.sub));
    expect((await exchangeSupport(exchangeRequest(grant))).status).toBe(403);
    await db.update(users).set({ staffRole: "SUPPORT" }).where(eq(users.id, support.session.sub));
    await revokeSessionToken({ jti: support.session.jti!, userId: support.session.sub, exp: support.session.exp });
    expect((await exchangeSupport(exchangeRequest(grant))).status).toBe(403);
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

describe("F03.01 support live hardening", () => {
  const feed = (cursor?: string) => new Request("https://example.test/api/activity" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""));
  it("isolates activity, pages beyond 100, rejects foreign replies and revoked sessions", async () => {
    const tenantA = await makeTenant(), tenantB = await makeTenant();
    const a = await makeUser(null, tenantA, "OWNER"), b = await makeUser(null, tenantB, "OWNER");
    const staff = await makeUser("SUPPORT", null, "SUPER_ADMIN"), billing = await makeUser("BILLING", null, "SUPER_ADMIN");
    cookie.value = a.token;
    const created = await createOwnerTicket(request("POST", { subject: "Cursor fixture A", message: "Initial request" }));
    expect(created.status).toBe(201);
    const ticketA = (await created.json()).ticket.id;
    const baseline = await (await getOwnerActivity(feed())).json();
    expect(baseline.events).toEqual([]);
    cookie.value = b.token;
    const ticketB = (await (await createOwnerTicket(request("POST", { subject: "Cursor fixture B", message: "Initial request" }))).json()).ticket.id;
    expect((await replyOwner(request("PATCH", { action: "reply", ticketId: ticketA, body: "Denied" }))).status).toBe(404);
    expect((await getOwnerMessages(request("GET"), context(ticketA))).status).toBe(404);
    cookie.value = billing.token;
    expect((await getStaffActivity(feed())).status).toBe(403);
    cookie.value = staff.token;
    const staffBaseline = await (await getStaffActivity(feed())).json();
    const ids = Array.from({ length: 135 }, () => randomUUID());
    // Parallel API calls exercise transactional ordering and cursor boundaries.
    for (let i = 0; i < ids.length; i += 8) {
      const page = ids.slice(i, i + 8);
      const results = await Promise.all(page.map(messageId => replyStaff(request("POST", { body: "Incoming", messageId }), context(ticketA))));
      expect(results.every(r => r.status === 201)).toBe(true);
    }
    expect((await replyStaff(request("POST", { body: "Private", isInternalNote: true }), context(ticketA))).status).toBe(201);
    expect((await replyStaff(request("POST", { body: "Other tenant" }), context(ticketB))).status).toBe(201);
    cookie.value = a.token;
    const first = await (await getOwnerActivity(feed(baseline.cursor))).json();
    expect(first.events).toHaveLength(100);
    expect(first.hasMore).toBe(true);
    const second = await (await getOwnerActivity(feed(first.cursor))).json();
    expect(second.events).toHaveLength(35);
    expect(second.hasMore).toBe(false);
    expect(new Set([...first.events, ...second.events].map(e => e.id))).toEqual(new Set(ids));
    const idle = await Promise.all(Array.from({length: 8}, () => getOwnerActivity(feed(second.cursor))));
    for (const response of idle) {
      expect(response.status).toBe(200);
      expect((await response.json()).events).toEqual([]);
    }
    expect((await getOwnerActivity(feed("bad cursor"))).status).toBe(400);
    expect((await replyOwner(request("PATCH", { action: "reply", ticketId: ticketA, body: "Owner response" }))).status).toBe(200);
    cookie.value = staff.token;
    const incoming = await (await getStaffActivity(feed(staffBaseline.cursor))).json();
    expect(incoming.events.some((e: { ticketId: string }) => e.ticketId === ticketA)).toBe(true);
    await revokeSessionToken({jti: staff.session.jti!, userId: staff.session.sub, exp: staff.session.exp});
    expect((await getStaffActivity(feed(incoming.cursor))).status).toBe(401);
  });

  it("makes concurrent reply retries idempotent and audit assignments transactional", async () => {
    const tenant = await makeTenant();
    const owner = await makeUser(null, tenant, "OWNER");
    const staff = await makeUser("SUPPORT", null, "SUPER_ADMIN");
    const inactive = await makeUser("SUPPORT", null, "SUPER_ADMIN");
    const billing = await makeUser("BILLING", null, "SUPER_ADMIN");
    await db.update(users).set({ isActive: false }).where(eq(users.id, inactive.session.sub));
    cookie.value = owner.token;
    const created = await (await createOwnerTicket(request("POST", {subject:"Reply fixture", message:"Initial request"}))).json();
    const ticketId = created.ticket.id;
    const ownerId = randomUUID();
    const body = { action:"reply", ticketId, body:"Owner retry", messageId:ownerId };
    const responses = await Promise.all([replyOwner(request("PATCH", body)), replyOwner(request("PATCH", body))]);
    expect(responses.map(r => r.status)).toEqual([200,200]);
    expect((await replyOwner(request("PATCH", {...body, body:"Changed"}))).status).toBe(409);
    cookie.value = staff.token;
    const messageId = randomUUID();
    const responseBody = { messageId, body:"Staff retry" };
    const results = await Promise.all([replyStaff(request("POST", responseBody), context(ticketId)), replyStaff(request("POST", responseBody), context(ticketId))]);
    expect(results.map(r=>r.status).sort()).toEqual([200,201]);
    expect((await replyStaff(request("POST", {...responseBody, isInternalNote:true}), context(ticketId))).status).toBe(409);
    const messages = await db.select().from(saasTicketMessages).where(eq(saasTicketMessages.ticketId,ticketId));
    expect(messages).toHaveLength(3);
    for (const agent of [owner, inactive, billing]) expect((await patchAdminTicket(request("PATCH",{id:ticketId, assignedStaffUserId:agent.session.sub}))).status).toBe(400);
    expect((await patchAdminTicket(request("PATCH",{id:ticketId, assignedStaffUserId:staff.session.sub}))).status).toBe(200);
    expect((await patchAdminTicket(request("PATCH",{id:ticketId, assignedStaffUserId:null}))).status).toBe(200);
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.entityId,ticketId));
    expect(logs.map(log=>log.metadataJson)).toEqual(expect.arrayContaining([
      {previousStaffUserId:null,assignedStaffUserId:staff.session.sub},
      {previousStaffUserId:staff.session.sub,assignedStaffUserId:null},
    ]));
  });
});
