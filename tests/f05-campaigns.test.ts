import { randomUUID } from "node:crypto";
import { sql, eq } from "drizzle-orm";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { db } from "@/db";
import {
  tenants,
  users,
  clients,
  clientEmailVerifications,
  clientHistoryClaims,
  loyaltyEnrollments,
  loyaltyRewards,
  loyaltyPointLots,
  pushSubscriptions,
  auditLogs,
} from "@/db/schema";
import { configureProgram } from "@/modules/loyalty/service";
import { awardLoyaltyPoints } from "@/modules/marketing/service";
import {
  previewCampaign,
  queueCampaign,
  cancelCampaign,
  dispatchCampaigns,
  campaignOverview,
  unsubscribeEmail,
  unsubscribeToken,
} from "@/modules/loyalty/campaigns";

describe("F05 campaign operations", () => {
  let tenantId: string, ownerId: string, otherId: string, otherOwnerId: string;
  let createdUsers: string[];
  const campaign = () => ({
    requestId: randomUUID(),
    channel: "EMAIL" as const,
    segment: "ALL" as const,
    title: "F05 fixture",
    body: "Synthetic promotion",
    sendAfter: null as string | null,
  });
  async function member(tenant = tenantId, old = true, optIn = true) {
    const email = randomUUID() + "@example.invalid";
    const [user] = await db
      .insert(users)
      .values({ role: "CLIENT", email, fullName: "Fixture", passwordHash: "fixture" })
      .returning();
    createdUsers.push(user.id);
    const [client] = await db
      .insert(clients)
      .values({
        tenantId: tenant,
        userId: user.id,
        email,
        fullName: "Fixture",
        phone: randomUUID().slice(0, 12),
      })
      .returning();
    await db.insert(clientEmailVerifications).values({
      userId: user.id,
      email,
      nonce: randomUUID(),
      sentAt: new Date(),
      expiresAt: new Date(Date.now() + 60000),
      verifiedAt: new Date(),
    });
    await db.insert(clientHistoryClaims).values({
      tenantId: tenant,
      clientId: client.id,
      userId: user.id,
      email,
      status: "APPROVED",
    });
    await db.insert(loyaltyEnrollments).values({
      tenantId: tenant,
      clientId: client.id,
      enrolledAt: new Date(Date.now() - (old ? 60 : 2) * 86400000),
    });
    await db.execute(
      sql`UPDATE public.loyalty_enrollments SET email_opt_in=${optIn},campaign_opt_in=true,birthday_offer_opt_in=true,recovery_offer_opt_in=true,birth_month=2,birth_day=29 WHERE tenant_id=${tenant}::uuid AND client_id=${client.id}::uuid`,
    );
    return { clientId: client.id, userId: user.id };
  }
  const count = async (
    segment: Parameters<typeof previewCampaign>[1]["segment"],
    tenant = tenantId,
  ) => (await previewCampaign(tenant, { segment, channel: "EMAIL", sendAfter: null })).count;
  const history = async (id: unknown) =>
    (await campaignOverview(tenantId)).campaigns.find((c) => c.id === id);
  beforeEach(async () => {
    vi.stubEnv("LOYALTY_CAMPAIGNS_MODE", "sandbox");
    createdUsers = [];
    const zoneOffset = 12 - new Date().getUTCHours();
    const zone =
      zoneOffset === 0 ? "UTC" : "Etc/GMT" + (zoneOffset > 0 ? "-" : "+") + Math.abs(zoneOffset);
    const [a, b] = await db
      .insert(tenants)
      .values([
        { slug: "f05-" + randomUUID(), name: "F05 A", timezone: zone },
        { slug: "f05-" + randomUUID(), name: "F05 B" },
      ])
      .returning();
    tenantId = a.id;
    otherId = b.id;
    const [owner, other] = await db
      .insert(users)
      .values([
        {
          tenantId,
          role: "OWNER",
          email: randomUUID() + "@example.invalid",
          fullName: "Owner A",
          passwordHash: "fixture",
        },
        {
          tenantId: otherId,
          role: "OWNER",
          email: randomUUID() + "@example.invalid",
          fullName: "Owner B",
          passwordHash: "fixture",
        },
      ])
      .returning();
    ownerId = owner.id;
    otherOwnerId = other.id;
    for (const [tenant, actor] of [
      [tenantId, ownerId],
      [otherId, otherOwnerId],
    ])
      await configureProgram(tenant, actor, {
        isActive: true,
        mode: "SPEND",
        points: 1,
        spendStepCents: 10000,
        silverPoints: 10,
        goldPoints: 50,
        vipPoints: 80,
        expiryDays: 5,
      });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    for (const tenant of [tenantId, otherId]) {
      await db.delete(auditLogs).where(eq(auditLogs.tenantId, tenant));
      await db.delete(tenants).where(eq(tenants.id, tenant));
    }
    for (const id of createdUsers) await db.delete(users).where(eq(users.id, id));
  });

  it("covers all eight segments, leap day, channel consent, identity and tenant exclusion", async () => {
    const a = await member(),
      b = await member(tenantId, false),
      c = await member(tenantId, true, false);
    await member(otherId);
    await awardLoyaltyPoints({
      tenantId,
      clientId: a.clientId,
      actorUserId: ownerId,
      points: 80,
      reason: "fixture",
    });
    await db
      .update(loyaltyPointLots)
      .set({ expiresAt: new Date(Date.now() + 5 * 86400000) })
      .where(eq(loyaltyPointLots.clientId, a.clientId));
    await db
      .insert(loyaltyRewards)
      .values({ tenantId, name: "Fixture", pointsRequired: 100, discountPercent: 20 });
    expect(await count("ALL")).toBe(2);
    expect(await count("INACTIVE")).toBe(1);
    expect(await count("VIP")).toBe(1);
    expect(await count("EXPIRING")).toBe(1);
    expect(await count("NEW")).toBe(1);
    expect(await count("NEAR_REWARD")).toBe(1);
    expect(await count("RECOVERY")).toBe(1);
    expect(await count("ALL", otherId)).toBe(1);
    expect(
      (await previewCampaign(tenantId, { segment: "ALL", channel: "PUSH", sendAfter: null })).count,
    ).toBe(0);
    await db
      .insert(pushSubscriptions)
      .values({
        userId: a.userId,
        endpoint: "https://fcm.googleapis.com/fcm/send/" + randomUUID(),
        p256dh: "fixture",
        auth: "fixture",
      });
    await db.execute(
      sql`UPDATE public.loyalty_enrollments SET push_opt_in=true WHERE client_id=${a.clientId}::uuid`,
    );
    expect(
      (await previewCampaign(tenantId, { segment: "ALL", channel: "PUSH", sendAfter: null })).count,
    ).toBe(1);
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, a.userId));
    expect(
      (await previewCampaign(tenantId, { segment: "ALL", channel: "PUSH", sendAfter: null })).count,
    ).toBe(0);
    // A UTC March 1 instant is still February 28 at this barbería; 2031 is not a leap year.
    await db.execute(
      sql`UPDATE public.tenants SET timezone='America/Tijuana' WHERE id=${tenantId}::uuid`,
    );
    const birthday = async (at: string) =>
      Number(
        (
          await db.execute(
            sql`SELECT count(*) AS n FROM public.loyalty_campaign_audience(${tenantId}::uuid,'BIRTHDAY','EMAIL',${at}::timestamptz)`,
          )
        ).rows[0].n,
      );
    expect(await birthday("2031-03-01T06:30:00Z")).toBe(2);
    expect(await birthday("2031-03-01T09:30:00Z")).toBe(0);
    await db.execute(
      sql`UPDATE public.loyalty_enrollments SET birthday_offer_opt_in=false,recovery_offer_opt_in=false WHERE client_id=${a.clientId}::uuid`,
    );
    expect(await birthday("2031-03-01T06:30:00Z")).toBe(1);
    expect(await count("RECOVERY")).toBe(0);
    await db.update(users).set({ isActive: false }).where(eq(users.id, b.userId));
    await db
      .update(users)
      .set({ email: "changed-" + randomUUID() + "@example.invalid" })
      .where(eq(users.id, c.userId));
    expect(await count("ALL")).toBe(1);
  });

  it("freezes audience, rejects changed replay and foreign owners, preserves opt-out and channel quota", async () => {
    const a = await member();
    const p = campaign();
    await expect(queueCampaign(tenantId, otherOwnerId, p)).rejects.toThrow("Permisos");
    const scheduled = { ...p, sendAfter: new Date(Date.now() + 3600000).toISOString() };
    const j = await queueCampaign(tenantId, ownerId, scheduled);
    await expect(
      queueCampaign(tenantId, ownerId, { ...scheduled, sendAfter: null }),
    ).rejects.toThrow("Solicitud");
    await expect(
      queueCampaign(tenantId, ownerId, { ...scheduled, title: "Changed" }),
    ).rejects.toThrow("Solicitud");
    expect(await queueCampaign(tenantId, ownerId, scheduled)).toEqual(j);
    await expect(cancelCampaign(tenantId, otherOwnerId, String(j.id))).rejects.toThrow("Permisos");
    await expect(cancelCampaign(otherId, otherOwnerId, String(j.id))).rejects.toThrow("disponible");
    await cancelCampaign(tenantId, ownerId, String(j.id));
    const immediate = campaign();
    const queued = await queueCampaign(tenantId, ownerId, immediate);
    expect(await queueCampaign(tenantId, ownerId, immediate)).toEqual(queued);
    await expect(
      queueCampaign(tenantId, ownerId, { ...immediate, sendAfter: new Date().toISOString() }),
    ).rejects.toThrow("Solicitud");
    await member(); // New consent does not expand frozen audience.
    const token = await unsubscribeToken(tenantId, a.clientId, a.userId);
    await expect(unsubscribeEmail(token + "x")).rejects.toThrow();
    await expect(
      unsubscribeEmail(await unsubscribeToken(tenantId, a.clientId, a.userId, 1)),
    ).rejects.toThrow();
    await unsubscribeEmail(token);
    await unsubscribeEmail(token);
    const transport = vi.fn().mockResolvedValue("ACCEPTED");
    expect(await dispatchCampaigns(5, transport)).toBe(1);
    expect(transport).not.toHaveBeenCalled();
    expect(await history(queued.id)).toMatchObject({
      recipients: 1,
      skipped: 1,
      sandbox: 0,
      pending: 0,
    });
    await cancelCampaign(tenantId, ownerId, String(queued.id));
    await expect(queueCampaign(tenantId, ownerId, campaign())).rejects.toThrow("periodo");
  });

  it("separates live quotas and sandbox, serializes concurrent dispatch and cancellation with retry", async () => {
    await member();
    const sandbox = await queueCampaign(tenantId, ownerId, campaign());
    expect(await dispatchCampaigns()).toBe(1);
    expect(await history(sandbox.id)).toMatchObject({ sandbox: 1 });
    vi.stubEnv("LOYALTY_CAMPAIGNS_MODE", "live");
    const live = await queueCampaign(tenantId, ownerId, campaign());
    let release!: () => void;
    let started!: () => void;
    const ready = new Promise<void>((r) => {
      started = r;
    });
    const hold = new Promise<void>((r) => {
      release = r;
    });
    const transport = vi.fn(async () => {
      started();
      await hold;
      return "RETRY" as const;
    });
    const work = dispatchCampaigns(5, transport);
    try {
      await Promise.race([
        ready,
        new Promise<never>((_, reject) => setTimeout(() => reject(Error("No transport")), 5000)),
      ]);
      expect(await dispatchCampaigns(5, transport)).toBe(0);
      await cancelCampaign(tenantId, ownerId, String(live.id));
    } finally {
      release();
      await work;
    }
    expect(transport).toHaveBeenCalledTimes(1);
    expect(await history(live.id)).toMatchObject({ pending: 0, skipped: 1, retrying: 0 });
    await expect(queueCampaign(tenantId, ownerId, campaign())).rejects.toThrow("periodo");
  });

  it("marks crash ambiguity, expires stale work, never resends and records degraded cron", async () => {
    await member();
    const p = campaign();
    const j = await queueCampaign(tenantId, ownerId, p);
    await db.execute(
      sql`UPDATE public.loyalty_campaign_deliveries SET status='DISPATCHING',claimed_at=now()-interval '16 minutes',attempts=1 WHERE campaign_id=${String(j.id)}::uuid`,
    );
    const transport = vi.fn().mockResolvedValue("ACCEPTED");
    expect(await dispatchCampaigns(5, transport)).toBe(0);
    expect(await history(j.id)).toMatchObject({ uncertain: 1, pending: 0 });
    const cron = await db.execute(
      sql`SELECT status FROM public.cron_job_runs WHERE job_key='loyalty-campaigns' ORDER BY started_at DESC LIMIT 1`,
    );
    expect(cron.rows[0].status).toBe("DEGRADED");
    await queueCampaign(tenantId, ownerId, {
      ...campaign(),
      sendAfter: new Date(Date.now() + 2 * 86400000).toISOString(),
    });
    await db.execute(
      sql`UPDATE public.loyalty_campaign_jobs SET send_after=now()-interval '25 hours' WHERE tenant_id=${tenantId}::uuid AND id<>${String(j.id)}::uuid`,
    );
    expect(await dispatchCampaigns(5, transport)).toBe(0);
    expect(transport).not.toHaveBeenCalled();
    const outcomes = await db.execute(
      sql`SELECT status,last_error FROM public.loyalty_campaign_deliveries WHERE tenant_id=${tenantId}::uuid ORDER BY status`,
    );
    expect(outcomes.rows).toEqual([
      { status: "SKIPPED", last_error: "EXPIRED" },
      { status: "UNCERTAIN", last_error: "AMBIGUOUS" },
    ]);
  });

  it("uses the real email adapter with a simulated provider and never retries an ambiguous outcome", async () => {
    await member();
    vi.stubEnv("LOYALTY_CAMPAIGNS_MODE", "live");
    vi.stubEnv("NOTIFICATIONS_MODE", "live");
    vi.stubEnv("RESEND_API_KEY", "fixture-not-real");
    vi.stubEnv("RESEND_FROM_EMAIL", "fixture@example.invalid");
    vi.stubEnv("APP_URL", "https://example.invalid");
    const provider = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429 }))
      .mockResolvedValueOnce(new Response("", { status: 503 }));
    vi.stubGlobal("fetch", provider);
    const j = await queueCampaign(tenantId, ownerId, campaign());
    expect(await dispatchCampaigns()).toBe(1);
    expect(await history(j.id)).toMatchObject({ pending: 1, retrying: 1 });
    const first = provider.mock.calls[0];
    expect(first[0]).toBe("https://api.resend.com/emails");
    expect(first[1].redirect).toBe("error");
    expect(first[1].headers["Idempotency-Key"]).toMatch(/^bt-loyalty-/);
    const payload = JSON.parse(first[1].body);
    expect(payload.text).toContain("https://example.invalid/api/client/loyalty/unsubscribe?token=");
    await db.execute(
      sql`UPDATE public.loyalty_campaign_deliveries SET next_attempt_at=now()-interval '1 second' WHERE campaign_id=${String(j.id)}::uuid`,
    );
    expect(await dispatchCampaigns()).toBe(1);
    expect(provider.mock.calls[1][1].headers["Idempotency-Key"]).toBe(
      first[1].headers["Idempotency-Key"],
    );
    expect(await history(j.id)).toMatchObject({ pending: 0, uncertain: 1, accepted: 0 });
    expect(await dispatchCampaigns()).toBe(0);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it("rejects zero and over-50 audiences atomically, including simultaneous requests", async () => {
    await expect(queueCampaign(tenantId, ownerId, campaign())).rejects.toThrow("1 a 50");
    for (let i = 0; i < 51; i++) await member();
    expect(await count("ALL")).toBe(51);
    await expect(queueCampaign(tenantId, ownerId, campaign())).rejects.toThrow("1 a 50");
    expect((await campaignOverview(tenantId)).campaigns).toHaveLength(0);
    await db.execute(
      sql`UPDATE public.loyalty_enrollments SET email_opt_in=false WHERE tenant_id=${tenantId}::uuid AND client_id=(SELECT client_id FROM public.loyalty_enrollments WHERE tenant_id=${tenantId}::uuid LIMIT 1)`,
    );
    const pair = await Promise.allSettled([
      queueCampaign(tenantId, ownerId, campaign()),
      queueCampaign(tenantId, ownerId, campaign()),
    ]);
    expect(pair.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await campaignOverview(tenantId)).campaigns[0]).toMatchObject({
      recipients: 50,
      pending: 50,
    });
  }, 20000);
});
