import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { tenants, users, type UserRole } from "@/db/schema";
import { isSessionIdentityCurrent } from "@/lib/auth/session";
import type { SessionPayload } from "@/lib/auth/jwt";

const tenantIds: string[] = [];
const userIds: string[] = [];

async function makeTenant() {
  const [tenant] = await db.insert(tenants)
    .values({ slug: "f01-" + randomUUID(), name: "F01 isolation test" })
    .returning({ id: tenants.id });
  tenantIds.push(tenant.id);
  return tenant.id;
}

async function makeUser(role: UserRole, tenantId: string | null, totpEnabled = false): Promise<SessionPayload> {
  const email = `f01-${randomUUID()}@example.invalid`;
  const [user] = await db.insert(users).values({
    role, tenantId, email, fullName: "F01 test user", passwordHash: "not-a-login-password", totpEnabled,
  }).returning({ id: users.id });
  userIds.push(user.id);
  return { sub: user.id, role, tenantId, email, fullName: "F01 test user", twoFactorVerified: true };
}

afterAll(async () => {
  for (const id of userIds) await db.delete(users).where(eq(users.id, id));
  for (const id of tenantIds) await db.delete(tenants).where(eq(tenants.id, id));
});

describe("F01.01: current session identity against PostgreSQL", () => {
  it("accepts a current active owner in their own barbería", async () => {
    const owner = await makeUser("OWNER", await makeTenant());
    expect(await isSessionIdentityCurrent(owner)).toBe(true);
  });
  it("rejects a disabled user and a deleted user", async () => {
    const owner = await makeUser("OWNER", await makeTenant());
    await db.update(users).set({ isActive: false }).where(eq(users.id, owner.sub));
    expect(await isSessionIdentityCurrent(owner)).toBe(false);
    await db.delete(users).where(eq(users.id, owner.sub));
    expect(await isSessionIdentityCurrent(owner)).toBe(false);
  });
  it("rejects an old session after a role change", async () => {
    const owner = await makeUser("OWNER", await makeTenant());
    await db.update(users).set({ role: "BARBER" }).where(eq(users.id, owner.sub));
    expect(await isSessionIdentityCurrent(owner)).toBe(false);
    expect(await isSessionIdentityCurrent({ ...owner, role: "BARBER" })).toBe(true);
  });
  it("rejects access to the former barbería after the user is reassigned", async () => {
    const owner = await makeUser("OWNER", await makeTenant());
    const otherTenant = await makeTenant();
    await db.update(users).set({ tenantId: otherTenant }).where(eq(users.id, owner.sub));
    expect(await isSessionIdentityCurrent(owner)).toBe(false);
    expect(await isSessionIdentityCurrent({ ...owner, tenantId: otherTenant })).toBe(true);
  });
  it("rejects sessions for suspended and deleted barberías", async () => {
    const tenantId = await makeTenant();
    const owner = await makeUser("OWNER", tenantId);
    await db.update(tenants).set({ status: "SUSPENDED" }).where(eq(tenants.id, tenantId));
    expect(await isSessionIdentityCurrent(owner)).toBe(false);
    await db.update(tenants).set({ status: "DELETED" }).where(eq(tenants.id, tenantId));
    expect(await isSessionIdentityCurrent(owner)).toBe(false);
  });
  it("keeps global client accounts functional but rejects tenant-less operators", async () => {
    expect(await isSessionIdentityCurrent(await makeUser("CLIENT", null))).toBe(true);
    expect(await isSessionIdentityCurrent(await makeUser("OWNER", null))).toBe(false);
  });
  it("requires current MFA enrollment and verified Staff sessions", async () => {
    const admin = await makeUser("SUPER_ADMIN", null, true);
    expect(await isSessionIdentityCurrent(admin)).toBe(true);
    expect(await isSessionIdentityCurrent({ ...admin, twoFactorVerified: false })).toBe(false);
    await db.update(users).set({ totpEnabled: false }).where(eq(users.id, admin.sub));
    expect(await isSessionIdentityCurrent(admin)).toBe(false);
  });
  it("rejects malformed or nonexistent identity IDs", async () => {
    const client = await makeUser("CLIENT", null);
    expect(await isSessionIdentityCurrent({ ...client, sub: "invalid" })).toBe(false);
    expect(await isSessionIdentityCurrent({ ...client, sub: randomUUID() })).toBe(false);
  });
});
