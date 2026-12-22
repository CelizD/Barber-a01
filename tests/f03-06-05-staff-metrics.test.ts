import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { authLoginAttempts, saasSystemEvents, userSessions, users, type StaffRole } from "@/db/schema";
import { GET } from "@/app/api/admin/observability/route";
import { GET as health } from "@/app/api/health/route";
import { signRecordedSession } from "./helpers/recorded-session";

const jar = vi.hoisted(() => ({ token:"" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name:string) => name==="vorantheus_session" && jar.token ? { value:jar.token } : undefined }) }));
const ids: string[] = [];
let eventId: string;
async function account(staffRole: StaffRole | null) {
  const [u] = await db.insert(users).values({ email:randomUUID()+"@example.invalid", fullName:"Fixture", passwordHash:"unused", role:staffRole?"SUPER_ADMIN":"CLIENT", tenantId:null, staffRole, totpEnabled:!!staffRole }).returning();
  ids.push(u.id);
  return signRecordedSession({sub:u.id,role:u.role,tenantId:null,email:u.email,fullName:u.fullName,twoFactorVerified:!!staffRole});
}
describe("Staff monitoring RBAC and data minimization", () => {
  let admin: string, auditor: string, support: string, customer: string;
  beforeAll(async () => {
    admin=await account("ADMIN"); auditor=await account("AUDITOR"); support=await account("SUPPORT"); customer=await account(null);
    [ { id:eventId } ] = await db.insert(saasSystemEvents).values({ category:"API_ERROR", source:"fixture", message:"Synthetic event", metadataJson:{ secret:"never-return-this-metadata" } }).returning({id:saasSystemEvents.id});
  });
  afterAll(async () => {
    if(eventId) await db.delete(saasSystemEvents).where(eq(saasSystemEvents.id,eventId));
    if(ids.length) await db.delete(users).where(inArray(users.id,ids));
  });
  it("denies anonymous, customers and Staff without infrastructure permission", async () => {
    for(const [token,status] of [["",401],[customer,403],[support,403]] as const) {
      jar.token=token;
      const res=await GET();
      expect(res.status).toBe(status);
      expect(await res.text()).not.toContain("rssMiB");
    }
  });
  it("shows aggregate process metrics, accurate counts and no event metadata to permitted Staff", async () => {
    await health();
    for(const token of [admin,auditor]) {
      jar.token=token;
      const res=await GET();
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      const body=await res.json();
      expect(body.runtime.scope).toBe("process");
      expect(body.runtime.pool).toMatchObject({total:expect.any(Number),idle:expect.any(Number),waiting:expect.any(Number)});
      expect(body.runtime.process.rssMiB).toBeGreaterThan(0);
      expect(body.runtime.routes.find((r:{operation:string})=>r.operation==="GET /api/health").requests).toBeGreaterThan(0);
      expect(body.events.find((e:{id:string})=>e.id===eventId)).not.toHaveProperty("metadataJson");
      expect(JSON.stringify(body)).not.toContain("never-return-this-metadata");
      const [{count:sessions}] = await db.select({count:sql<number>`count(*)::int`}).from(userSessions).where(and(isNull(userSessions.revokedAt),gt(userSessions.expiresAt,new Date())));
      const [{count:lockouts}] = await db.select({count:sql<number>`count(*)::int`}).from(authLoginAttempts).where(gt(authLoginAttempts.lockedUntil,new Date()));
      expect(body.metrics.activeSessionsCount).toBe(sessions);
      expect(body.metrics.activeLockoutsCount).toBe(lockouts);
    }
  });
});
