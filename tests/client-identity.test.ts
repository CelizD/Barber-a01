import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { db } from "@/db";
import { appointments, barbers, clients, clientEmailVerifications, clientHistoryClaims, services, tenants, users } from "@/db/schema";
import type { SessionPayload } from "@/lib/auth/jwt";
import { isClientEmailVerified, listApprovedClientRecords, listHistoryClaims, requestClientHistory, reviewHistoryClaim, sendClientCode, verifyClientCode } from "@/modules/client-portal/identity";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("verifies email once and only exposes historical data after a tenant-scoped independent review", async () => {
  const tag = randomUUID();
  const [tenant] = await db.insert(tenants).values({ slug: "identity-" + tag, name: "Identity test" }).returning();
  const [otherTenant] = await db.insert(tenants).values({ slug: "other-" + tag, name: "Other" }).returning();
  const [user] = await db.insert(users).values({ email: tag + "@example.test", fullName: "Client", role: "CLIENT", passwordHash: "test" }).returning();
  const [owner] = await db.insert(users).values({ email: "owner-" + user.email, fullName: "Owner", role: "OWNER", tenantId: tenant.id, passwordHash: "test" }).returning();
  const [other] = await db.insert(users).values({ email: "other-" + user.email, fullName: "Other", role: "OWNER", tenantId: otherTenant.id, passwordHash: "test" }).returning();
  const session = (u: typeof user): SessionPayload => ({ sub: u.id, email: u.email, role: u.role, fullName: u.fullName, tenantId: u.tenantId, twoFactorVerified: true });
  const s = session(user), o = session(owner), wrongTenant = session(other);
  let apptId: string | undefined;
  try {
    const [client] = await db.insert(clients).values({ tenantId: tenant.id, userId: user.id, email: user.email,
      phone: "+1555" + tag.slice(0, 8), fullName: "Historical record" }).returning();
    const [barber] = await db.insert(barbers).values({ tenantId: tenant.id, displayName: "Test" }).returning();
    const [service] = await db.insert(services).values({ tenantId: tenant.id, name: "Test", priceCents: 100 }).returning();
    const token = randomUUID().replace(/-/g, "");
    const [appt] = await db.insert(appointments).values({ tenantId: tenant.id, clientId: client.id, barberId: barber.id,
      serviceId: service.id, priceCents: 100, startsAt: new Date(), endsAt: new Date(Date.now() + 3600000),
      manageToken: token, reviewToken: randomUUID() }).returning();
    apptId = appt.id;
    expect(await listApprovedClientRecords(s)).toEqual([]);
    await expect(requestClientHistory(s, tenant.slug, token)).rejects.toMatchObject({ status: 403 });
    vi.stubEnv("NOTIFICATIONS_MODE", "sandbox");
    await expect(sendClientCode(s)).rejects.toMatchObject({ status: 503 });
    vi.stubEnv("NOTIFICATIONS_MODE", "live");
    vi.stubEnv("RESEND_API_KEY", "fake-key");
    let code = "";
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const data = JSON.parse(String(init.body));
      code = String(data.text).match(/\b\d{8}\b/)?.[0] ?? "";
      expect(data.to).toEqual([user.email]);
      return new Response("{}", { status: 200 });
    }));
    expect(await sendClientCode(s)).toEqual({ verified: false });
    expect(code).toMatch(/^\d{8}$/);
    await expect(sendClientCode(s)).rejects.toMatchObject({ status: 429 });
    const wrong = code === "00000000" ? "11111111" : "00000000";
    for (let i = 0; i < 5; i++) await expect(verifyClientCode(s, wrong)).rejects.toMatchObject({ status: 400 });
    await expect(verifyClientCode(s, code)).rejects.toMatchObject({ status: 400 });
    await db.update(clientEmailVerifications).set({ sentAt: new Date(Date.now() - 61000) }).where(eq(clientEmailVerifications.userId, user.id));
    await sendClientCode(s);
    const [proof] = await db.select().from(clientEmailVerifications).where(eq(clientEmailVerifications.userId, user.id));
    expect(proof.codeHash).not.toBe(code);
    expect(await verifyClientCode(s, code)).toEqual({ verified: true });
    expect(await isClientEmailVerified(s)).toBe(true);
    await expect(verifyClientCode(s, code)).rejects.toMatchObject({ status: 400 });
    expect(await listApprovedClientRecords(s)).toEqual([]);
    await requestClientHistory(s, otherTenant.slug, token);
    expect(await listHistoryClaims(o)).toEqual([]);
    await requestClientHistory(s, tenant.slug, token);
    await requestClientHistory(s, tenant.slug, token);
    const pending = await listHistoryClaims(o);
    expect(pending).toHaveLength(1);
    const claim = pending[0];
    expect(await listHistoryClaims(wrongTenant)).toEqual([]);
    await expect(reviewHistoryClaim(wrongTenant, claim.id, "APPROVE", true)).rejects.toMatchObject({ status: 404 });
    await expect(reviewHistoryClaim(o, claim.id, "APPROVE", false)).rejects.toMatchObject({ status: 400 });
    await expect(reviewHistoryClaim({ ...o, impersonatedByAdminId: randomUUID() }, claim.id, "APPROVE", true)).rejects.toMatchObject({ status: 403 });
    expect(await listApprovedClientRecords(s)).toEqual([]);
    await reviewHistoryClaim(o, claim.id, "APPROVE", true);
    expect(await listApprovedClientRecords(s)).toEqual([{ id: client.id, tenantId: tenant.id }]);
    const [reviewed] = await db.select().from(clientHistoryClaims).where(and(eq(clientHistoryClaims.id, claim.id), eq(clientHistoryClaims.tenantId, tenant.id)));
    expect(reviewed.reviewedByUserId).toBe(owner.id);
    await db.update(users).set({ email: "new-" + user.email }).where(eq(users.id, user.id));
    expect(await listApprovedClientRecords(s)).toEqual([]);
  } finally {
    if (apptId) await db.delete(appointments).where(eq(appointments.id, apptId));
    await db.delete(users).where(eq(users.id, user.id));
    await db.delete(tenants).where(eq(tenants.id, tenant.id));
    await db.delete(tenants).where(eq(tenants.id, otherTenant.id));
  }
});
