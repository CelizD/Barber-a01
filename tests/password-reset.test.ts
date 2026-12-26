import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, authLoginAttempts, tenants, users, userSessions } from "@/db/schema";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { createResetToken, RESET_TTL_MS, resetPassword, sendPasswordReset } from "@/lib/auth/password-reset";
import { loginAccountKey, recordLoginFailure } from "@/lib/auth/rate-limit";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as confirm } from "@/app/api/auth/password/reset/confirm/route";
import { POST as requestReset } from "@/app/api/auth/password/reset/request/route";

const pending = vi.hoisted(() => [] as (() => Promise<void>)[]);
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => { pending.push(task); },
}));

const oldPass = "Local-QA-2026!Secure", newPass = "Local-QA-New-2026!Strong";
const ids: string[] = [], tenantIds: string[] = [];
const ip = () => "2001:db8::" + randomUUID().slice(0, 4);
const req = (body: object) => new Request("https://example.invalid/api", {
  method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": ip() }, body: JSON.stringify(body),
});
async function account(values: Partial<typeof users.$inferInsert> = {}) {
  const [tenant] = await db.insert(tenants).values({ name: "Reset QA", slug: "reset-" + randomUUID() }).returning();
  tenantIds.push(tenant.id);
  const [user] = await db.insert(users).values({
    email: randomUUID() + "@example.invalid", fullName: "QA", role: "OWNER", tenantId: tenant.id,
    passwordHash: hashPassword(oldPass), ...values,
  }).returning();
  ids.push(user.id);
  return user;
}
const reload = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0];

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response("{}"));
beforeEach(() => {
  pending.length = 0; fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("NOTIFICATIONS_MODE", "live"); vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.stubEnv("APP_URL", "https://barber.example.invalid");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
afterAll(async () => {
  await db.delete(auditLogs).where(inArray(auditLogs.actorUserId, ids));
  await db.delete(users).where(inArray(users.id, ids));
  await db.delete(tenants).where(inArray(tenants.id, tenantIds));
});

describe("password reset by email", () => {
  it("emails a link that changes the password once, revokes sessions and lifts the account lock", async () => {
    const user = await account();
    expect((await login(req({ email: user.email, password: oldPass }))).status).toBe(200);
    for (let i = 0; i < 9; i++) await recordLoginFailure(loginAccountKey(user.email));

    expect((await requestReset(req({ email: user.email.toUpperCase() }))).status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    await pending[0]();
    const mail = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(mail.to).toEqual([user.email]);
    const token = /https:\/\/barber\.example\.invalid\/login\/restablecer#token=(\S+)/.exec(mail.text)![1];

    expect((await confirm(req({ token, newPassword: "short" }))).status).toBe(400);
    expect((await confirm(req({ token, newPassword: newPass }))).status).toBe(200);
    expect(verifyPassword(newPass, (await reload(user.id)).passwordHash)).toBe(true);
    expect(await db.select().from(userSessions).where(and(eq(userSessions.userId, user.id), isNull(userSessions.revokedAt)))).toHaveLength(0);
    expect(await db.select().from(authLoginAttempts).where(eq(authLoginAttempts.identifier, loginAccountKey(user.email)))).toHaveLength(0);
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.actorUserId, user.id), eq(auditLogs.action, "AUTH_PASSWORD_RESET")));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(token);

    expect((await confirm(req({ token, newPassword: "Another-QA-2026!Pass" }))).status).toBe(400);
    expect((await login(req({ email: user.email, password: newPass }))).status).toBe(200);
  });

  it("lets only one of two simultaneous uses win", async () => {
    const user = await account(), token = createResetToken(user);
    const results = await Promise.all([resetPassword(token, newPass), resetPassword(token, "Another-QA-2026!Pass")]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("rejects expired, altered and foreign tokens", async () => {
    const user = await account(), other = await account(), token = createResetToken(user);
    const [, exp, mac] = token.split(".");
    expect(await resetPassword(token, newPass, Date.now() + RESET_TTL_MS + 1000)).toBeNull();
    for (const bad of [`${other.id}.${exp}.${mac}`, `${user.id}.${Number(exp) - 1}.${mac}`, `${user.id}.${exp}.${"A".repeat(43)}`, "x", "..", token + ".x"])
      expect(await resetPassword(bad, newPass)).toBeNull();
    expect((await reload(user.id)).passwordHash).toBe(user.passwordHash);
  });

  it("answers the same for unknown accounts and never emails inactive or Staff accounts", async () => {
    const known = await account(), inactive = await account({ isActive: false }), staff = await account({ role: "SUPER_ADMIN", tenantId: null });
    const answers = [];
    for (const email of [known.email, "nobody-" + randomUUID() + "@example.invalid"]) {
      const response = await requestReset(req({ email }));
      answers.push([response.status, await response.text()]);
    }
    expect(answers[0]).toEqual(answers[1]);
    for (const user of [inactive, staff]) {
      await sendPasswordReset(user.email);
      expect(await resetPassword(createResetToken(user), newPass)).toBeNull();
    }
    await pending[1]();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("caps emails per account and reports unavailability when email is not live", async () => {
    const user = await account();
    for (let i = 0; i < 5; i++) await sendPasswordReset(user.email);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.stubEnv("NOTIFICATIONS_MODE", "sandbox");
    expect((await requestReset(req({ email: user.email }))).status).toBe(503);
  });
});
