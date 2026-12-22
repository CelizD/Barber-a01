import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { barberPortfolioItems, barbers, tenants, users, type UserRole } from "@/db/schema";
import { GET } from "@/app/api/portfolio/route";
import { sessionScopeKey, verifySessionToken } from "@/lib/auth/jwt";
import { signRecordedSession } from "./helpers/recorded-session";

const cookie = vi.hoisted(() => ({ token: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => name === "vorantheus_session" && cookie.token ? { value: cookie.token } : undefined }) }));

async function shop() {
  const [tenant] = await db.insert(tenants).values({ slug: "perf-gallery-" + randomUUID(), name: "Local gallery" }).returning();
  async function account(role: UserRole) {
    const [user] = await db.insert(users).values({ tenantId: tenant.id, email: randomUUID()+"@example.invalid", fullName: "Fixture", passwordHash: "unused", role }).returning();
    const token = await signRecordedSession({ sub: user.id, role, tenantId: tenant.id, email: user.email, fullName: user.fullName, twoFactorVerified: true });
    return { user, token };
  }
  const owner = await account("OWNER"), barberUser = await account("BARBER"), receptionist = await account("RECEPTIONIST");
  const [barber] = await db.insert(barbers).values({ tenantId: tenant.id, displayName: "Fixture barber", userId: barberUser.user.id }).returning();
  const [item] = await db.insert(barberPortfolioItems).values({ tenantId: tenant.id, barberId: barber.id, imageUrl: "/fixture.jpg", title: "Fixture" }).returning();
  return { tenant, owner, barberUser, receptionist, barber, item };
}
const request = (barberId?: string) => new Request("https://example.invalid/api/portfolio" + (barberId ? "?barberId=" + barberId : ""));
describe("F03.06.04 on-demand gallery", () => {
  let a: Awaited<ReturnType<typeof shop>>, b: Awaited<ReturnType<typeof shop>>;
  beforeAll(async () => { a = await shop(); b = await shop(); });
  afterAll(async () => { for (const s of [a,b]) if (s) await db.delete(tenants).where(eq(tenants.id,s.tenant.id)); });
  it("returns only scoped rows with explicit no-store and identity metadata", async () => {
    cookie.token = a.owner.token;
    const res = await GET(request());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.scope).toBe(sessionScopeKey((await verifySessionToken(a.owner.token))!));
    expect(body.items.map((item: {id:string}) => item.id)).toEqual([a.item.id]);
    expect((await (await GET(request(b.barber.id))).json()).items).toEqual([]);
    cookie.token = a.barberUser.token;
    expect((await GET(request(b.barber.id))).status).toBe(403);
    expect((await (await GET(request())).json()).items.map((item: {id:string}) => item.id)).toEqual([a.item.id]);
    cookie.token = a.receptionist.token;
    expect((await GET(request())).status).toBe(403);
    cookie.token = "";
    expect((await GET(request())).status).toBe(401);
  });
});
