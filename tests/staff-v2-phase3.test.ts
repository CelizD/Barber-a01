import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { saasApiKeys, saasReleases, saasSystemEvents, tenants } from "@/db/schema";

describe("Staff OS v2.0 Phase 3 — Observability, API Keys & Releases", () => {
  it("has initial v2.0.0 production release seeded via migration 0015", async () => {
    const releases = await db.select().from(saasReleases);
    expect(releases.some((r) => r.version === "v2.0.0")).toBe(true);
  });

  it("stores tenant API keys hashed with SHA-256 and logs resolvable system events", async () => {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    expect(tenant).toBeTruthy();

    const rawKey = `vb_live_${randomBytes(16).toString("hex")}`;
    const keyHash = createHash("sha256").update(rawKey).digest("hex");

    const [createdKey] = await db
      .insert(saasApiKeys)
      .values({
        tenantId: tenant!.id,
        name: "Vitest ERP Key",
        keyPrefix: `${rawKey.slice(0, 16)}...`,
        keyHash,
        rateLimitPerMin: 120,
      })
      .returning();

    expect(createdKey.keyHash).toBe(keyHash);
    expect(createdKey.keyHash).not.toBe(rawKey);

    const [ev] = await db
      .insert(saasSystemEvents)
      .values({
        category: "SECURITY_ALERT",
        severity: "WARNING",
        source: "vitest",
        message: "Prueba de alerta de seguridad",
        tenantId: tenant!.id,
      })
      .returning();

    expect(ev.status).toBe("OPEN");

    // Cleanup test records
    await db.delete(saasApiKeys).where(eq(saasApiKeys.id, createdKey.id));
    await db.delete(saasSystemEvents).where(eq(saasSystemEvents.id, ev.id));
  });
});
