import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { clients, tenants, users } from "@/db/schema";
import { signRecordedSession } from "./helpers/recorded-session";
import { GET } from "@/app/api/clients/route";

const cookie = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => cookie.value ? { value: cookie.value } : undefined }) }));
const request = (params: Record<string, string> = {}) => new Request("https://example.test/api/clients?" + new URLSearchParams(params));
async function shop() {
  const [tenant] = await db.insert(tenants).values({ slug: "crm-" + randomUUID(), name: "CRM fixture" }).returning();
  const [owner] = await db.insert(users).values({ tenantId: tenant.id, role: "OWNER", email: randomUUID()+"@example.invalid", fullName: "Owner", passwordHash: "fixture-only" }).returning();
  const token = await signRecordedSession({ sub: owner.id, tenantId: tenant.id, role: "OWNER", email: owner.email, fullName: owner.fullName, twoFactorVerified: true });
  return { tenant, token };
}
describe("F03.06.03 CRM pagination", () => {
  let a: Awaited<ReturnType<typeof shop>>, b: Awaited<ReturnType<typeof shop>>;
  let expected: string[];
  beforeAll(async () => {
    a = await shop(); b = await shop();
    const rows = await db.insert(clients).values(Array.from({ length: 105 }, (_, i) => ({
      tenantId: a.tenant.id, fullName: i === 104 ? "Target 100% literal" : "Fixture " + i,
      phone: String(i), email: i === 104 ? "target@example.invalid" : null,
      notes: "test private note", visitsCount: i === 104 ? 0 : 4,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    }))).returning();
    // Same millisecond, distinct PostgreSQL microseconds; also identical keys apart from ID.
    await db.execute(sql`UPDATE clients SET created_at=created_at + interval '1 microsecond' WHERE id=${rows[0].id}`);
    expected = rows.map(r => r.id);
    await db.insert(clients).values({ tenantId: b.tenant.id, fullName: "Target 100% foreign", phone: "999" });
  });
  afterAll(async () => {
    for (const shop of [a,b]) if (shop) await db.delete(tenants).where(eq(tenants.id, shop.tenant.id));
  });
  it("traverses every row once, even with timestamp ties and microseconds", async () => {
    cookie.value = a.token;
    let cursor: string | null = null;
    const seen: string[] = [];
    const sizes: number[] = [];
    do {
      const res = await GET(request({ limit: "50", view: "crm", ...(cursor ? {cursor} : {}) }));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      const data = await res.json();
      sizes.push(data.clients.length);
      seen.push(...data.clients.map((r: {id: string}) => r.id));
      cursor = data.nextCursor;
      expect(sizes.length).toBeLessThan(4);
    } while (cursor);
    expect(sizes).toEqual([50,50,5]);
    expect(seen.sort()).toEqual([...expected].sort());
  });
  it("preserves a boundary with sub-millisecond precision", async () => {
    cookie.value = a.token;
    const first = await (await GET(request({ limit: "1" }))).json();
    const second = await (await GET(request({ cursor: first.nextCursor, limit: "1" }))).json();
    expect(first.clients[0].id).toBe(expected[0]);
    expect(second.clients[0].visitsCount).toBe(4);
    expect(second.clients[0].id).not.toBe(first.clients[0].id);
  });
  it("searches outside initial results, treats wildcards literally and minimizes selector payload", async () => {
    cookie.value = a.token;
    const data = await (await GET(request({ q: "100%", view: "selector" }))).json();
    expect(data.clients).toEqual([{ id: expect.any(String), fullName: "Target 100% literal", phone: "104" }]);
    expect(data.nextCursor).toBeNull();
    expect((await (await GET(request({ q: "TARGET@EXAMPLE.INVALID" }))).json()).clients).toHaveLength(1);
    expect((await GET(request())).status).toBe(200);
  });
  it("rejects bad limits/cursors, changed filters and foreign cursor reuse", async () => {
    cookie.value = a.token;
    const invalid: Record<string,string>[] = [{limit:"0"}, {limit:"201"}, {limit:"1.1"}, {cursor:"invalid"}];
    for (const params of invalid) {
      expect((await GET(request(params))).status).toBe(400);
    }
    const { nextCursor } = await (await GET(request({ limit: "1" }))).json();
    expect((await GET(request({ cursor: nextCursor, q:"Fixture" }))).status).toBe(400);
    cookie.value = b.token;
    expect((await GET(request({ cursor: nextCursor }))).status).toBe(400);
    expect((await (await GET(request({ q: "Fixture" }))).json()).clients).toEqual([]);
    cookie.value = "";
    expect((await GET(request())).status).toBe(401);
  });
});
