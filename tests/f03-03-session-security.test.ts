import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, pool } from "@/db";
import { auditLogs, tenants, users, userSessions, revokedSessions, type UserRole } from "@/db/schema";
import { hashPassword } from "@/lib/auth/password";
import { signSessionToken, verifySessionToken } from "@/lib/auth/jwt";
import { getSession, recordUserSession, isSessionRevoked, revokeSessionToken } from "@/lib/auth/session";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { POST as changePassword } from "@/app/api/auth/password/route";
import { GET as list, DELETE as remove } from "@/app/api/auth/sessions/route";
import { GET as securityActivity, DELETE as forgetDevice } from "@/app/api/auth/security/route";
import { GET as me } from "@/app/api/auth/me/route";
import { signTwoFactorChallenge, bindTwoFactorCredentials } from "@/lib/auth/jwt";
import { POST as verifyMfa } from "@/app/api/auth/2fa/verify/route";
import { generateTotpSecret, generateCurrentTotpCode } from "@/lib/auth/totp";
import { sealTotpSecret } from "@/lib/auth/totp-storage";

const jar = vi.hoisted(() => ({ token: "", challenge: "", proofs: new Map<string,string>() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => {
  const value = name === "vorantheus_session" ? jar.token : name === "vorantheus_2fa_challenge" ? jar.challenge : name === "vorantheus_session_proof" ? jar.proofs.get(jar.token) : "";
  return value ? { value } : undefined;
} }) }));
const pass = "Local-Test!2026-Strong";
const nextPass = "Local-Changed!2026-Strong";
const created: string[] = [], companies: string[] = [];
const req = (body: object, method = "POST") => new Request("https://session-fixture.example.invalid/api", { method, headers: {
  "Content-Type": "application/json", Origin: "https://session-fixture.example.invalid", "User-Agent": "Session QA fixture",
}, body: JSON.stringify(body) });
async function account(role: UserRole = "CLIENT", tenantId: string | null = null, extra: Partial<typeof users.$inferInsert> = {}) {
  const [u] = await db.insert(users).values({ email: randomUUID()+"@example.invalid", fullName: "F03.03 fixture", role, tenantId,
    passwordHash: hashPassword(pass), ...extra }).returning();
  created.push(u.id); return u;
}
async function tenant() {
  const [t] = await db.insert(tenants).values({ slug: "f0303-"+randomUUID(), name: "F03.03 fixture" }).returning();
  companies.push(t.id); return t.id;
}
async function authenticate(u: typeof users.$inferSelect, password = pass) {
  const res = await login(req({ email: u.email, password }));
  expect(res.status).toBe(200);
  const token = res.cookies.get("vorantheus_session")?.value;
  expect(token).toBeTruthy();
  jar.proofs.set(token!, res.cookies.get("vorantheus_session_proof")!.value);
  return token!;
}
async function activeRows(userId: string) {
  return db.select().from(userSessions).where(and(eq(userSessions.userId, userId), eq(userSessions.sessionKind,"PRIMARY"), isNull(userSessions.revokedAt)));
}
const claims = async (token: string) => (await verifySessionToken(token))!;
afterEach(() => { jar.token = ""; jar.challenge = ""; jar.proofs.clear(); vi.unstubAllEnvs(); });
afterAll(async () => {
  if (created.length) { await db.delete(auditLogs).where(inArray(auditLogs.actorUserId, created)); await db.delete(users).where(inArray(users.id, created)); }
  if (companies.length) await db.delete(tenants).where(inArray(tenants.id, companies));
});

describe("F03.03 single primary session and revocation", () => {
  it("checks the live deny-list even when the session record is still active", async () => {
    const u = await account();
    jar.token = await authenticate(u);
    const session = await claims(jar.token);
    const queries = vi.spyOn(pool, "query");
    try {
      expect(await getSession()).toBeTruthy();
      expect(queries).toHaveBeenCalledTimes(1);
    } finally { queries.mockRestore(); }
    await db.insert(revokedSessions).values({ jti: session.jti!, userId: u.id, expiresAt: new Date(session.exp! * 1000) });
    expect(await activeRows(u.id)).toHaveLength(1);
    expect(await getSession()).toBeNull();
  });

  it("serializes five successful concurrent credential logins and rejects all four copied old tokens", async () => {
    const u = await account();
    const tokens = await Promise.all(Array.from({ length: 5 }, () => authenticate(u)));
    const rows = await activeRows(u.id);
    expect(rows).toHaveLength(1);
    const verified = [];
    for (const token of tokens) {
      jar.token = token;
      verified.push((await getSession())?.jti ?? null);
    }
    expect(verified.filter(Boolean)).toEqual([rows[0].jti]);
    const all = await db.select().from(userSessions).where(eq(userSessions.userId, u.id));
    expect(all).toHaveLength(5);
    expect(all.filter(s => s.revokedAt)).toHaveLength(4);
    for (const old of all.filter(s => s.revokedAt)) expect(await isSessionRevoked(old.jti)).toBe(true);
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.actorUserId,u.id),eq(auditLogs.action,"AUTH_LOGIN")))).toHaveLength(5);
    await expect(db.insert(userSessions).values({ userId: u.id, jti: randomUUID(), expiresAt: new Date(Date.now()+60000) })).rejects.toThrow();
    // Even a signed, still-unexpired token cannot bypass the recorded database identity.
  });
  it("failed password, stale logout and stale DELETE do not revoke the latest session", async () => {
    const u = await account();
    const old = await authenticate(u), latest = await authenticate(u);
    expect((await login(req({ email: u.email, password: "wrong-password" }))).status).toBe(401);
    jar.token = old;
    expect((await remove(req({mode:"all_others"},"DELETE"))).status).toBe(401);
    expect((await logout()).status).toBe(200);
    jar.token = latest;
    expect((await getSession())?.sub).toBe(u.id);
    expect((await me()).headers.get("cache-control")).toContain("no-store");
  });
  it("isolates device history and revocation across tenants and never publishes JTI or tokens", async () => {
    const a = await account("OWNER", await tenant()), b = await account("OWNER", await tenant());
    const aOld = await authenticate(a), aToken = await authenticate(a), bToken = await authenticate(b);
    const [other] = await activeRows(b.id);
    jar.token = aToken;
    const response = await list(), data = await response.json();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(data.sessions).toHaveLength(2);
    expect(data.sessions.filter((s: { current:boolean }) => s.current)).toHaveLength(1);
    expect(JSON.stringify(data)).not.toContain((await claims(aToken)).jti!);
    expect(JSON.stringify(data)).not.toContain(other.id);
    expect((await remove(req({mode:"single",id:other.id},"DELETE"))).status).toBe(404);
    expect((await remove(req({mode:"single",id:"no-uuid"},"DELETE"))).status).toBe(400);
    const old = data.sessions.find((s: { status:string })=>s.status==="revoked");
    expect((await (await remove(req({mode:"single",id:old.id},"DELETE"))).json()).revokedCount).toBe(0);
    jar.token = bToken; expect((await getSession())?.sub).toBe(b.id);
    jar.token = aOld; expect(await getSession()).toBeNull();
    jar.token = aToken;
    const current = data.sessions.find((s: { current:boolean })=>s.current);
    const revoked = await remove(req({mode:"single",id:current.id},"DELETE"));
    expect((await revoked.json()).currentRevoked).toBe(true);
    expect(revoked.cookies.get("vorantheus_session")?.value).toBe("");
    expect(await getSession()).toBeNull();
  });
  it("retires expired rows, tracks activity without extending expiry, and refuses a forged identity", async () => {
    const u = await account();
    const expired = randomUUID();
    await db.insert(userSessions).values({userId:u.id,jti:expired,expiresAt:new Date(Date.now()-1000)});
    const token = await authenticate(u);
    expect(await isSessionRevoked(expired)).toBe(true);
    const current = (await activeRows(u.id))[0];
    await db.update(userSessions).set({lastSeenAt:new Date(Date.now()-600000)}).where(eq(userSessions.id,current.id));
    jar.token = token;
    expect(await getSession()).toBeTruthy();
    const [seen] = await activeRows(u.id);
    expect(seen.lastSeenAt.getTime()).toBeGreaterThan(Date.now()-60000);
    expect(seen.expiresAt.getTime()).toBe(current.expiresAt.getTime());
    const wrong = await account();
    jar.token = await signSessionToken({ ...(await claims(token)), sub: wrong.id, email:wrong.email });
    expect(await getSession()).toBeNull();
  });
  it("rotates current token when password changes, rejects old credentials and preserves absolute expiry", async () => {
    const u = await account();
    const token = await authenticate(u);
    jar.token = token;
    const old = await claims(token);
    const [one,two] = await Promise.all([changePassword(req({currentPassword:pass,newPassword:nextPass})),changePassword(req({currentPassword:pass,newPassword:nextPass}))]);
    expect([one.status,two.status].sort()).toEqual([200,401]);
    const winner = one.status===200 ? one : two;
    const replacement = winner.cookies.get("vorantheus_session")!.value;
    jar.proofs.set(replacement, winner.cookies.get("vorantheus_session_proof")!.value);
    const next = await claims(replacement);
    expect(next.jti).not.toBe(old.jti);
    expect(next.exp).toBe(old.exp);
    expect(await getSession()).toBeNull();
    jar.token = replacement; expect(await getSession()).toBeTruthy();
    expect((await login(req({email:u.email,password:pass}))).status).toBe(401);
    expect(await authenticate(u,nextPass)).toBeTruthy();
    expect(await getSession()).toBeNull();
  });
  it("enforces separate assisted sessions and revokes child on parent replacement without expelling owner", async () => {
    const owner = await account("OWNER", await tenant());
    const operator = await account("SUPER_ADMIN",null,{staffRole:"SUPPORT",totpEnabled:true});
    const ownerToken = await authenticate(owner);
    const parentJti = randomUUID();
    const expiresAt = new Date(Date.now()+600000);
    await recordUserSession({userId:operator.id,jti:parentJti,exp:Math.floor(expiresAt.getTime()/1000)});
    const childJti = randomUUID();
    await db.insert(userSessions).values({userId:owner.id,jti:childJti,sessionKind:"SUPPORT",parentJti,expiresAt});
    const child = await signSessionToken({...await claims(ownerToken),jti:childJti,impersonatedByAdminId:operator.id,impersonatedByAdminJti:parentJti},Math.floor(expiresAt.getTime()/1000));
    jar.token = child; expect(await getSession()).toBeTruthy();
    expect((await list()).status).toBe(403);
    expect((await remove(req({mode:"all_others"},"DELETE"))).status).toBe(403);
    expect((await securityActivity()).status).toBe(403);
    expect((await forgetDevice(req({id:randomUUID()},"DELETE"))).status).toBe(403);
    jar.token = ownerToken; expect(await getSession()).toBeTruthy();
    const items = (await (await list()).json()).sessions;
    expect(items.find((s:{kind:string})=>s.kind==="SUPPORT").userAgent).toBeNull();
    await recordUserSession({userId:operator.id,jti:randomUUID(),exp:Math.floor(expiresAt.getTime()/1000)});
    jar.token = child; expect(await getSession()).toBeNull();
    expect(await isSessionRevoked(childJti)).toBe(true);
    jar.token = ownerToken; expect(await getSession()).toBeTruthy();
    await revokeSessionToken({jti:parentJti,userId:owner.id}); // wrong owner cannot affect Staff
    expect(await activeRows(operator.id)).toHaveLength(1);
  });
  it("cancels an unconsumed Staff challenge on logout and only completes authentication once", async () => {
    const id = randomUUID(), secret = generateTotpSecret();
    const u = await account("SUPER_ADMIN",null,{id,staffRole:"SUPPORT",totpEnabled:true,totpSecret:sealTotpSecret(secret,id)});
    jar.challenge = await signTwoFactorChallenge(id,u.email,bindTwoFactorCredentials(u.passwordHash,u.totpSecret));
    const oldChallenge = jar.challenge;
    expect((await logout()).status).toBe(200);
    jar.challenge = oldChallenge;
    const code = generateCurrentTotpCode(secret,u.email);
    expect((await verifyMfa(req({code}))).status).toBe(401);
    const before = await activeRows(u.id); expect(before).toHaveLength(0);
    jar.challenge = await signTwoFactorChallenge(id,u.email,bindTwoFactorCredentials(u.passwordHash,u.totpSecret));
    const first = await verifyMfa(req({code})); expect(first.status).toBe(200);
    const firstToken = first.cookies.get("vorantheus_session")!.value;
    expect((await verifyMfa(req({code}))).status).toBe(401);
    jar.challenge = await signTwoFactorChallenge(id,u.email,bindTwoFactorCredentials(u.passwordHash,u.totpSecret));
    expect((await verifyMfa(req({code: generateCurrentTotpCode(secret,u.email)}))).status).toBe(200);
    jar.token = firstToken; expect(await getSession()).toBeNull();
    expect(await activeRows(u.id)).toHaveLength(1);
  });
});
