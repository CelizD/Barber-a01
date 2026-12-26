import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, sql, inArray } from "drizzle-orm";
import { SignJWT } from "jose";
import { db } from "@/db";
import { appointments, authLoginAttempts, barbers, clients, clientEmailVerifications, clientHistoryClaims, reviews, services, tenants, users, userSessions, revokedSessions, userRecoveryCodes, type UserRole } from "@/db/schema";
import { resolveDbSslConfig } from "@/lib/security/db-ssl";
import { browserMutationAllowed } from "@/lib/security/browser-request";
import { evaluateHostRoutePolicy } from "@/lib/security/hosts";
import { getJwtSecretString, signSessionToken, verifySessionToken, bindTwoFactorCredentials, signTwoFactorChallenge } from "@/lib/auth/jwt";
import { getSession, isRecordedSessionActive, revokeSessionToken } from "@/lib/auth/session";
import { reserveAuthAttempt, checkLoginRateLimit } from "@/lib/auth/rate-limit";
import { generateRecoveryCodesForUser, consumeRecoveryCode } from "@/lib/auth/recovery-codes";
import { hashPassword } from "@/lib/auth/password";
import { generateTotpSecret, generateCurrentTotpCode } from "@/lib/auth/totp";
import { sealTotpSecret } from "@/lib/auth/totp-storage";
import { PATCH as patchReceptionist } from "@/app/api/team/receptionists/route";
import { updateUserByAdmin } from "@/modules/admin/service";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as verifyMfa } from "@/app/api/auth/2fa/verify/route";
import { GET as publicBooking } from "@/app/api/public/[slug]/bookings/[token]/route";
import { GET as folioRead, POST as folioWrite } from "@/app/api/public/[slug]/reviews/by-folio/route";
import { POST as reviewTokenWrite } from "@/app/api/public/[slug]/reviews/[token]/route";
import { GET as availability } from "@/app/api/public/[slug]/availability/route";
import { formatAppointmentFolio } from "@/lib/booking/folio";
import { notifyTenantStaffOnNewBooking, savePushSubscription } from "@/modules/push/service";
import { createPublicBooking } from "@/modules/booking/service";
import { signRecordedSession } from "./helpers/recorded-session";

const jar = vi.hoisted(() => ({ session: "", challenge: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => {
  const value = name === "vorantheus_session" ? jar.session : name === "vorantheus_2fa_challenge" ? jar.challenge : "";
  return value ? { value } : undefined;
} }) }));
const req = (body: object, url = "https://example.test/api") => new Request(url, { method: "POST", headers: { "Content-Type": "application/json", origin: new URL(url).origin }, body: JSON.stringify(body) });
const userIds: string[] = [], tenantIds: string[] = [], appointmentIds: string[] = [], rateKeys: string[] = [];
const tag = randomUUID();
const payload = (u: typeof users.$inferSelect) => ({ sub: u.id, email: u.email, fullName: u.fullName, role: u.role, tenantId: u.tenantId, twoFactorVerified: true });
async function makeUser(role: UserRole, tenantId: string | null = null, extra: Partial<typeof users.$inferInsert> = {}) {
  const [u] = await db.insert(users).values({ role, tenantId, email: randomUUID() + "@example.invalid", fullName: "Security fixture", passwordHash: hashPassword("LocalTest!2026"), ...extra }).returning();
  userIds.push(u.id); return u;
}
async function makeTenant() {
  const [t] = await db.insert(tenants).values({ slug: "security-" + randomUUID(), name: "Security fixture" }).returning();
  tenantIds.push(t.id); return t;
}
let a: Awaited<ReturnType<typeof makeTenant>>, b: typeof a;
let clientUser: Awaited<ReturnType<typeof makeUser>>, outsider: typeof clientUser;
let appt: typeof appointments.$inferSelect, foreignBarber: typeof barbers.$inferSelect, localService: typeof services.$inferSelect;
beforeAll(async () => {
  a = await makeTenant(); b = await makeTenant();
  clientUser = await makeUser("CLIENT"); outsider = await makeUser("CLIENT");
  const [crm] = await db.insert(clients).values({ tenantId: a.id, userId: clientUser.id, email: clientUser.email, phone: "+15550000001", fullName: "Private client" }).returning();
  await db.insert(clientEmailVerifications).values({ userId: clientUser.id, email: clientUser.email, nonce: randomUUID(), sentAt: new Date(), expiresAt: new Date(Date.now() + 60_000), verifiedAt: new Date() });
  await db.insert(clientHistoryClaims).values({ tenantId: a.id, clientId: crm.id, userId: clientUser.id, email: clientUser.email, status: "APPROVED" });
  const [barber] = await db.insert(barbers).values({ tenantId: a.id, displayName: "Local barber" }).returning();
  [foreignBarber] = await db.insert(barbers).values({ tenantId: b.id, displayName: "Other tenant barber" }).returning();
  [localService] = await db.insert(services).values({ tenantId: a.id, name: "Local service", priceCents: 100 }).returning();
  [appt] = await db.insert(appointments).values({
    tenantId: a.id, clientId: crm.id, barberId: barber.id, serviceId: localService.id, priceCents: 100,
    startsAt: new Date(), endsAt: new Date(Date.now() + 3600000), status: "COMPLETED",
    manageToken: "mng_" + randomUUID().replace(/-/g,""), reviewToken: "rev_" + randomUUID().replace(/-/g,"")
  }).returning();
  appointmentIds.push(appt.id);
});
afterEach(() => { jar.session = ""; jar.challenge = ""; vi.unstubAllEnvs(); });
afterAll(async () => {
  if (appointmentIds.length) await db.delete(appointments).where(inArray(appointments.id, appointmentIds));
  if (userIds.length) { await db.delete(revokedSessions).where(inArray(revokedSessions.userId, userIds)); await db.delete(users).where(inArray(users.id, userIds)); }
  if (tenantIds.length) await db.delete(tenants).where(inArray(tenants.id, tenantIds));
  if (rateKeys.length) await db.delete(authLoginAttempts).where(inArray(authLoginAttempts.identifier, rateKeys));
});
describe("F02.06 browser boundaries", () => {
  it("rejects mismatched sibling origin, missing cookie origin, opaque origin and preserves independent provider protocols", () => {
    const r = (headers: HeadersInit, method = "POST") => new Request("https://barber.example.test/api/tenant/settings", { method, headers });
    expect(browserMutationAllowed(r({ origin: "https://barber.example.test" }), "/api/tenant/settings")).toBe(true);
    expect(browserMutationAllowed(r({ origin: "https://marketplace.example.test", cookie: "session=x" }), "/api/tenant/settings")).toBe(false);
    expect(browserMutationAllowed(r({ cookie: "session=x" }), "/api/tenant/settings")).toBe(false);
    expect(browserMutationAllowed(new Request("http://localhost:3000/api/auth/login",{method:"POST",headers:{host:"127.0.0.1:3000",origin:"http://127.0.0.1:3000"}}), "/api/auth/login")).toBe(true);
    expect(browserMutationAllowed(new Request("https://internal.example/api/auth/login",{method:"POST",headers:{host:"barber.example.test", "x-forwarded-host":"other.example.test",origin:"https://other.example.test"}}), "/api/auth/login")).toBe(false);
    expect(browserMutationAllowed(r({ origin: "null" }), "/api/tenant/settings")).toBe(false);
    expect(browserMutationAllowed(r({ "sec-fetch-site": "cross-site" }), "/api/auth/login")).toBe(false);
    expect(browserMutationAllowed(r({}, "GET"), "/api/tenant/settings")).toBe(true);
    expect(browserMutationAllowed(r({}), "/api/webhooks/payments")).toBe(true);
    expect(browserMutationAllowed(r({ origin: "https://staff.example.test" }), "/api/auth/support/handoff")).toBe(true);
  });
  it("verifies the TLS certificate by default and does not silently accept sslmode=no-verify", () => {
    vi.stubEnv("DATABASE_SSL", "");
    vi.stubEnv("DATABASE_SSL_CA", "");
    expect(resolveDbSslConfig("postgresql://user:pw@db.example.test/db?sslmode=require")?.rejectUnauthorized).toBe(true);
    expect(resolveDbSslConfig("postgresql://user:pw@db.example.test/db?sslmode=no-verify")?.rejectUnauthorized).toBe(true);
    expect(resolveDbSslConfig("postgresql://localhost/db")).toBeUndefined();
  });
  it("blocks Staff API on all non-Staff surfaces including commercial marketing", () => {
    const domains = { staffHost: "staff.example.test", saasHost: "barber.example.test", marketingHost: "shop.example.test", bookingHost: "booking.example.test", marketplaceHost: "market.example.test" };
    for (const host of Object.values(domains).filter(host => host !== domains.staffHost)) {
      for (const pathname of ["/api/admin/users", "/api/auth/2fa/verify", "/api/staff/gate"]) expect(evaluateHostRoutePolicy({ host, pathname, domains }).action).toBe("block");
    }
    expect(evaluateHostRoutePolicy({ host: domains.staffHost, pathname: "/api/admin/users", domains }).action).toBe("allow");
  });
});
describe("F02.06 authenticated sessions and MFA", () => {
  it("requires a recorded, unexpired session of the same user and rejects signed legacy claims without expiry", async () => {
    const u = await makeUser("CLIENT");
    jar.session = await signSessionToken(payload(u));
    expect(await getSession()).toBeNull();
    jar.session = await signRecordedSession(payload(u));
    const current = (await getSession())!;
    expect(current.sub).toBe(u.id);
    expect(await isRecordedSessionActive({ ...current, sub: outsider.id })).toBe(false);
    await db.update(userSessions).set({ revokedAt: new Date() }).where(eq(userSessions.jti, current.jti!));
    expect(await getSession()).toBeNull();
    jar.session = await signRecordedSession(payload(u));
    const next = (await getSession())!;
    await revokeSessionToken({ jti: next.jti!, userId: u.id, exp: next.exp });
    expect(await getSession()).toBeNull();
    const malformed = await new SignJWT({ role: "CLIENT", email: u.email, tenantId: null, twoFactorVerified: true })
      .setProtectedHeader({ alg: "HS256" }).setSubject(u.id).setIssuedAt().setJti(randomUUID()).sign(new TextEncoder().encode(getJwtSecretString()));
    expect(await verifySessionToken(malformed)).toBeNull();
  });
  it("revokes employee sessions on owner password reset and Staff role changes, even after reinstatement", async () => {
    const owner = await makeUser("OWNER",a.id);
    const employee = await makeUser("RECEPTIONIST",a.id);
    const stale = await signRecordedSession(payload(employee));
    jar.session = await signRecordedSession(payload(owner));
    const reset = await patchReceptionist(new Request("https://example.test/api",{method:"PATCH", headers:{"Content-Type":"application/json",origin:"https://example.test"}, body:JSON.stringify({id:employee.id,resetPassword:true})}));
    expect(reset.status).toBe(200);
    jar.session=stale;
    expect(await getSession()).toBeNull();
    const next = await signRecordedSession(payload(employee));
    await updateUserByAdmin({ userId:employee.id, role:"BARBER",actorAdminId:owner.id });
    await updateUserByAdmin({ userId:employee.id, role:"RECEPTIONIST",actorAdminId:owner.id });
    jar.session=next;
    expect(await getSession()).toBeNull();
  });
  it("counts concurrent attempts atomically and rate-limits after eight attempts", async () => {
    const key = "test-rate:" + tag; rateKeys.push(key);
    const granted = await Promise.all(Array.from({ length: 20 }, () => reserveAuthAttempt(key)));
    expect(granted.filter(Boolean)).toHaveLength(8);
    expect((await checkLoginRateLimit(key)).allowed).toBe(false);
  });
  it("uses each recovery code at most once under concurrent requests", async () => {
    const u = await makeUser("SUPER_ADMIN");
    const [code] = await generateRecoveryCodesForUser(u.id, 1);
    const results = await Promise.all(Array.from({ length: 5 }, () => consumeRecoveryCode(u.id, code)));
    expect(results.filter(Boolean)).toHaveLength(1);
    const [used] = await db.select().from(userRecoveryCodes).where(eq(userRecoveryCodes.userId, u.id));
    expect(used.usedAt).toBeTruthy();
  });
  it("consumes an MFA challenge once, even on concurrent successful verification", async () => {
    const secret = generateTotpSecret();
    const id = randomUUID();
    const u = await makeUser("SUPER_ADMIN", null, { id, totpSecret: sealTotpSecret(secret, id), totpEnabled: true });
    jar.challenge = await signTwoFactorChallenge(u.id, u.email, bindTwoFactorCredentials(u.passwordHash, u.totpSecret));
    rateKeys.push("mfa-account:" + u.id);
    const code = generateCurrentTotpCode(secret, u.email);
    const statuses = await Promise.all([verifyMfa(req({ code })), verifyMfa(req({ code }))]);
    expect(statuses.map(r => r.status).sort()).toEqual([200, 401]);
    expect((await verifyMfa(req({ code }))).status).toBe(401);
    expect(await db.select().from(userSessions).where(eq(userSessions.userId, u.id))).toHaveLength(1);
  });
  it("rejects challenges after a password reset and limits guesses across challenges for the same account", async () => {
    const secret = generateTotpSecret(), id = randomUUID();
    const u = await makeUser("SUPER_ADMIN", null, { id, totpSecret: sealTotpSecret(secret,id), totpEnabled: true });
    jar.challenge = await signTwoFactorChallenge(u.id,u.email,bindTwoFactorCredentials(u.passwordHash,u.totpSecret));
    const changed = hashPassword("Changed!Pass2026");
    await db.update(users).set({ passwordHash: changed }).where(eq(users.id,u.id));
    expect((await verifyMfa(req({ code: generateCurrentTotpCode(secret,u.email) }))).status).toBe(401);
    rateKeys.push("mfa-account:" + u.id);
    for (let i = 0; i < 8; i++) {
      jar.challenge = await signTwoFactorChallenge(u.id,u.email,bindTwoFactorCredentials(changed,u.totpSecret));
      expect((await verifyMfa(req({ code: "invalid" }))).status).toBe(401);
    }
    expect((await verifyMfa(req({ code: generateCurrentTotpCode(secret,u.email) }))).status).toBe(429);
  });
  it("does not promote or reactivate an existing account via environment bootstrap credentials", async () => {
    const u = await makeUser("OWNER", a.id, { isActive: false });
    vi.stubEnv("STAFF_ADMIN_EMAIL",u.email); vi.stubEnv("STAFF_ADMIN_PASS","LocalTest!2026");
    rateKeys.push("login-account:" + u.email, "unknown-ip:" + u.email);
    expect((await login(req({ email: u.email,password: "LocalTest!2026" }))).status).toBe(401);
    const [current] = await db.select().from(users).where(eq(users.id,u.id));
    expect(current.role).toBe("OWNER"); expect(current.isActive).toBe(false);
    expect(current.tenantId).toBe(a.id);
  });
});
describe("F02.06 public booking and cross-tenant privacy", () => {
  it("does not let a guest or a different client search or submit a review by a guessed folio", async () => {
    const ctx = { params: Promise.resolve({ slug: a.slug }) };
    const folio = formatAppointmentFolio(appt.manageToken);
    const url = "https://example.test/api?folio=" + encodeURIComponent(folio);
    expect((await folioRead(new Request(url),ctx)).status).toBe(404);
    jar.session = await signRecordedSession(payload(outsider));
    expect((await folioRead(new Request(url),ctx)).status).toBe(404);
    expect((await folioWrite(req({ folio, rating: 1 }),ctx)).status).toBe(404);
    jar.session = await signRecordedSession(payload(clientUser));
    expect((await folioRead(new Request(url),ctx)).status).toBe(200);
    expect((await folioRead(new Request(url.slice(0,-4)),ctx)).status).toBe(404);
    expect((await folioRead(new Request(url),{params: Promise.resolve({slug:b.slug})})).status).toBe(404);
  });
  it("requires review token and matching barbería, and never exposes CRM IDs in public response", async () => {
    const ctx = (slug: string) => ({ params: Promise.resolve({ slug, token: appt.reviewToken }) });
    expect((await reviewTokenWrite(req({ rating: 5 }),ctx(b.slug))).status).toBe(404);
    const r = await reviewTokenWrite(req({ rating: 5 }),ctx(a.slug));
    expect(r.status).toBe(201);
    expect((await r.json()).review).not.toHaveProperty("clientId");
    expect((await reviewTokenWrite(req({ rating: 1 }),ctx(a.slug))).status).toBe(409);
    expect(await db.select().from(reviews).where(eq(reviews.appointmentId,appt.id))).toHaveLength(1);
  });
  it("rejects foreign barber availability and malformed identifiers", async () => {
    const ctx = { params: Promise.resolve({ slug: a.slug }) };
    const url = "https://example.test/api?date=2027-12-01&serviceId="+localService.id+"&barberId=";
    expect((await availability(new Request(url+foreignBarber.id),ctx)).status).toBe(404);
    expect((await availability(new Request(url+"bad-uuid"),ctx)).status).toBe(400);
  });
  it("blocks a cross-tenant booking reference at the database and keeps the valid token scoped", async () => {
    const ctx = { params: Promise.resolve({ slug: a.slug, token: appt.manageToken }) };
    expect((await publicBooking(new Request("https://example.test/api"),ctx)).status).toBe(200);
    await expect(db.update(appointments).set({ barberId: foreignBarber.id }).where(eq(appointments.id,appt.id)))
      .rejects.toMatchObject({cause:{code:"23503",constraint:"appointments_tenant_barber_fk"}});
    expect((await publicBooking(new Request("https://example.test/api"),ctx)).status).toBe(200);
    expect((await publicBooking(new Request("https://example.test/api"),{params:Promise.resolve({slug:b.slug,token:appt.manageToken})})).status).toBe(404);
    const [unchanged] = await db.select().from(appointments).where(eq(appointments.id,appt.id));
    expect(unchanged.barberId).toBe(appt.barberId);
  });
  it("preserves historical CRM data and displays only the newly supplied booking contact", async () => {
    const [shop] = await db.select().from(tenants).where(eq(tenants.slug,"vorantheus-club"));
    const [barber] = await db.select().from(barbers).where(and(eq(barbers.tenantId,shop.id),eq(barbers.isActive,true)));
    const [service] = await db.select().from(services).where(and(eq(services.tenantId,shop.id),eq(services.isActive,true)));
    const [crm] = await db.insert(clients).values({ tenantId: shop.id, fullName: "Historical private name", phone: "+525500012345", email: "historic@example.invalid", notes: "Protected note" }).returning();
    try {
      const d = new Date(Date.now()+70*86_400_000); while(d.getUTCDay()!==1) d.setUTCDate(d.getUTCDate()+1); d.setUTCHours(17,0,0,0);
      const booking = await createPublicBooking({ tenantSlug:shop.slug, barberId:barber.id, serviceId:service.id, startsAtIso:d.toISOString(), clientName:"Submitted guest",clientPhone:crm.phone,clientEmail:"guest@example.invalid" });
      appointmentIds.push(booking.appointment.id);
      expect(booking.appointment.clientId).toBe(crm.id);
      const [after] = await db.select().from(clients).where(eq(clients.id,crm.id));
      expect(after).toEqual(crm);
      const res = await publicBooking(new Request("https://example.test/api"),{params: Promise.resolve({slug:shop.slug,token:booking.appointment.manageToken})});
      expect((await res.json()).booking.clientName).toBe("Submitted guest");
      expect(booking.appointment.bookingContactEmail).toBe("guest@example.invalid");
      await db.delete(appointments).where(eq(appointments.id,booking.appointment.id));
    } finally { await db.delete(clients).where(eq(clients.id,crm.id)); }
  });
  it("dispatches booking pushes only to permitted staff and the assigned barber", async () => {
    const owner = await makeUser("OWNER", a.id);
    const noAgenda = await makeUser("RECEPTIONIST", a.id, { tenantPermissionsJson: [] });
    const reception = await makeUser("RECEPTIONIST", a.id, { tenantPermissionsJson: ["agenda"] });
    const assigned = await makeUser("BARBER", a.id, { tenantPermissionsJson: ["agenda","push"] });
    const another = await makeUser("BARBER", a.id, { tenantPermissionsJson: ["agenda","push"] });
    const [active] = await db.insert(barbers).values({ tenantId:a.id,userId:assigned.id,displayName:"Assigned barber" }).returning();
    await db.insert(barbers).values({ tenantId:a.id,userId:another.id,displayName:"Other barber" });
    for (const u of [owner,noAgenda,reception,assigned,another]) {
      await savePushSubscription({tenantId:a.id,userId:u.id,endpoint:"https://fcm.googleapis.com/fcm/send/"+u.id,p256dh:"fixture",auth:"fixture"});
    }
    vi.stubEnv("VAPID_PRIVATE_KEY","");
    const report = await notifyTenantStaffOnNewBooking({tenantId:a.id,barberId:active.id,clientName:"Private",serviceName:"Service",barberName:"Assigned",startsAtIso:new Date().toISOString(), timeZone: "America/Mexico_City"});
    expect(report).toEqual({sent:3,failed:0,mode:"sandbox"});
  });
  it("enables RLS and removes public Data API access on sensitive application tables", async () => {
    const result = await db.execute(sql`SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('appointments','clients','users','user_sessions','client_notifications','pos_sales','loyalty_enrollments','push_subscriptions')`);
    expect(result.rows).toHaveLength(8);
    expect(result.rows.every(r => r.relrowsecurity === true)).toBe(true);
    const roles = await db.execute(sql`SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated')`);
    for (const role of roles.rows) {
      const r = await db.execute(sql`SELECT has_table_privilege(${String(role.rolname)},'public.clients','SELECT') AS can_read, has_table_privilege(${String(role.rolname)},'public.users','UPDATE') AS can_write`);
      expect(r.rows[0]).toEqual({ can_read:false, can_write:false });
      // Exercise the actual permission boundary with a restricted connection role.
      if ((await db.execute(sql`SELECT rolsuper FROM pg_roles WHERE rolname=current_user`)).rows[0]?.rolsuper) {
        const name = String(role.rolname);
        await expect(db.transaction(async tx => {
          await tx.execute(sql.raw("SET LOCAL ROLE " + name)); // fixed allowlisted role names
          await tx.execute(sql`SELECT id FROM public.clients LIMIT 1`);
        })).rejects.toThrow();
      }
    }
  });
});
