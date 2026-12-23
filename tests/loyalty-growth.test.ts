import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { db } from "@/db";
import {
  tenants,
  users,
  clients,
  loyaltyEnrollments,
  clientEmailVerifications,
  clientHistoryClaims,
  auditLogs,
} from "@/db/schema";
import { configureProgram } from "@/modules/loyalty/service";
import {
  cardFor,
  claimReferral,
  saveReferralSettings,
  qualifyReferrals,
  grantCoupon,
  issueCoupon,
  saveChannels,
  clientGrowth,
} from "@/modules/loyalty/growth";
import { listPosRedemptions } from "@/modules/loyalty/redemption-history";
import { quotePosReward } from "@/modules/loyalty/pos";
import { createPosSale } from "@/modules/pos/service";
import { appendEntry } from "@/modules/payments/ledger";
import {
  queueCampaign,
  dispatchCampaigns,
  unsubscribeEmail,
  unsubscribeToken,
  campaignOverview,
  previewCampaign,
  cancelCampaign,
} from "@/modules/loyalty/campaigns";
import { allowedPushEndpoint } from "@/modules/push/service";
import { applePassJson, googleObject, zipStored, walletReadiness } from "@/modules/loyalty/wallet";
import type { SessionPayload } from "@/lib/auth/jwt";
it("builds distinct wallet IDs and refuses arbitrary push destinations", () => {
  const id = randomUUID(),
    p = { id, shopName: "Shop", balance: 12, url: "https://example.invalid/dashboard/client" };
  expect(applePassJson(p, "pass.example", "TEAM").barcodes[0].message).toBe(
    "BARBERTHEUS-CARD:" + id,
  );
  expect(googleObject(p, "123", "123.class").id).toBe("123.bt_" + id);
  expect(() => googleObject(p, "123", "456.class")).toThrow();
  const archive = zipStored({ "pass.json": Buffer.from("hello") });
  expect(archive.readUInt32LE(0)).toBe(0x04034b50);
  expect(archive.readUInt32LE(archive.length - 22)).toBe(0x06054b50);
  expect(walletReadiness()).toEqual({ apple: false, google: false });
  expect(allowedPushEndpoint("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
  expect(allowedPushEndpoint("https://fcm.googleapis.com.example.invalid/x")).toBe(false);
  expect(allowedPushEndpoint("https://127.0.0.1/x")).toBe(false);
});
it("isolates referrals, coupon redemption and campaign consent, deduplicates requests and excludes unsubscribed recipients", async () => {
  const tag = randomUUID();
  const [a, b] = await db
    .insert(tenants)
    .values([
      { slug: "growth-a-" + tag, name: "A" },
      { slug: "growth-b-" + tag, name: "B" },
    ])
    .returning();
  const [owner] = await db
    .insert(users)
    .values({
      tenantId: a.id,
      role: "OWNER",
      email: "owner-" + tag + "@example.invalid",
      fullName: "Owner",
      passwordHash: "fixture",
    })
    .returning();
  const [otherOwner] = await db
    .insert(users)
    .values({
      tenantId: b.id,
      role: "OWNER",
      email: "other-owner-" + tag + "@example.invalid",
      fullName: "Other owner",
      passwordHash: "fixture",
    })
    .returning();
  const make = async (tenantId: string, i: number) => {
    const email = i + "-" + tag + "@example.invalid";
    const [u] = await db
      .insert(users)
      .values({ role: "CLIENT", email, fullName: "Client " + i, passwordHash: "fixture" })
      .returning();
    const [c] = await db
      .insert(clients)
      .values({ tenantId, userId: u.id, email, phone: String(i), fullName: u.fullName })
      .returning();
    await db.insert(clientEmailVerifications).values({
      userId: u.id,
      email,
      nonce: randomUUID(),
      sentAt: new Date(),
      expiresAt: new Date(Date.now() + 60000),
      verifiedAt: new Date(),
    });
    await db
      .insert(clientHistoryClaims)
      .values({ userId: u.id, tenantId, clientId: c.id, email, status: "APPROVED" });
    await db
      .insert(loyaltyEnrollments)
      .values({ tenantId, clientId: c.id, enrolledAt: new Date(Date.now() - 40 * 86400000) });
    const session: SessionPayload = {
      sub: u.id,
      email,
      fullName: u.fullName,
      role: "CLIENT",
      tenantId: null,
      twoFactorVerified: true,
    };
    return { p: { tenantId, clientId: c.id }, session };
  };
  try {
    await configureProgram(a.id, owner.id, {
      isActive: true,
      mode: "SPEND",
      points: 1,
      spendStepCents: 10000,
    });
    await configureProgram(b.id, owner.id, {
      isActive: true,
      mode: "SPEND",
      points: 1,
      spendStepCents: 10000,
    });
    const c = await make(a.id, 1),
      d = await make(a.id, 2),
      e = await make(b.id, 3);
    await saveReferralSettings(a.id, owner.id, 10);
    const code = await cardFor(c.session, c.p);
    expect(await cardFor(c.session, c.p)).toBe(code);
    await expect(claimReferral(c.session, c.p, code)).rejects.toThrow();
    await expect(claimReferral(e.session, e.p, code)).rejects.toThrow();
    await claimReferral(d.session, d.p, code);
    await expect(claimReferral(d.session, d.p, code)).rejects.toThrow();
    expect(await qualifyReferrals()).toBe(0);
    // Simulate an old captured sale without modifying the immutable journal.
    const old = new Date(Date.now() - 15 * 86400000).toISOString(),
      older = new Date(Date.now() - 16 * 86400000).toISOString(),
      sid = randomUUID();
    await db.execute(
      sql`UPDATE public.loyalty_referrals SET claimed_at=${older}::timestamptz WHERE tenant_id=${a.id}::uuid AND referred_id=${d.p.clientId}::uuid`,
    );
    await db.execute(
      sql`INSERT INTO public.pos_sales(id,tenant_id,client_id,payment_method,payment_status,service_subtotal_cents,total_cents,created_at) VALUES(${sid}::uuid,${a.id}::uuid,${d.p.clientId}::uuid,'CARD','PAID',10000,10000,${old}::timestamptz)`,
    );
    await db.execute(
      sql`INSERT INTO public.financial_entries(tenant_id,reference_type,reference_id,kind,method,amount_cents,currency,resource_id,created_at) VALUES(${a.id}::uuid,'pos_sale',${sid}::uuid,'CAPTURE','CARD',10000,'MXN',${randomUUID()},${old}::timestamptz)`,
    );
    expect(await qualifyReferrals()).toBe(1);
    expect(await qualifyReferrals()).toBe(0);
    const referral = (await clientGrowth(c.session, c.p)).coupons[0];
    expect(referral.name).toBe("Recompensa por referido");
    await db.transaction((tx) =>
      appendEntry(tx, {
        tenantId: a.id,
        referenceType: "pos_sale",
        referenceId: sid,
        kind: "REFUND",
        method: "stripe",
        amountCents: -100,
        currency: "MXN",
        resourceId: randomUUID(),
      }),
    );
    await expect(issueCoupon(c.session, c.p, String(referral.id))).rejects.toThrow();
    const p = {
      clientId: c.p.clientId,
      name: "Corte especial",
      discountPercent: 20,
      days: 10,
      requestId: randomUUID(),
    };
    const coupon = await grantCoupon(a.id, owner.id, p);
    expect(await grantCoupon(a.id, owner.id, p)).toEqual(coupon);
    await expect(grantCoupon(b.id, owner.id, p)).rejects.toThrow();
    await expect(issueCoupon(d.session, d.p, String(coupon.id))).rejects.toThrow();
    const original = await issueCoupon(c.session, c.p, String(coupon.id));
    // A code from a different previously verified identity cannot be used on the current profile.
    await db.execute(
      sql`UPDATE public.loyalty_coupons SET token_user_id=${d.session.sub}::uuid WHERE id=${String(coupon.id)}::uuid`,
    );
    await expect(
      quotePosReward({ ...c.p, token: original.token, serviceSubtotalCents: 10000 }),
    ).rejects.toThrow("Cupón no disponible");
    const expired = await issueCoupon(c.session, c.p, String(coupon.id));
    await db.execute(
      sql`UPDATE public.loyalty_coupons SET token_expires_at=now()-interval '1 second' WHERE id=${String(coupon.id)}::uuid`,
    );
    await expect(
      quotePosReward({ ...c.p, token: expired.token, serviceSubtotalCents: 10000 }),
    ).rejects.toThrow("Cupón no disponible");
    const qr = await issueCoupon(c.session, c.p, String(coupon.id));
    expect(
      await quotePosReward({ ...c.p, token: qr.token, serviceSubtotalCents: 10000 }),
    ).toMatchObject({ discountCents: 2000, pointsRequired: 0 });
    const checkout = {
      ...c.p,
      cashierUserId: owner.id,
      serviceSubtotalCents: 10000,
      tipCents: 0,
      paymentMethod: "CASH" as const,
      cashReceivedCents: 8000,
      expectedTotalCents: 8000,
      checkoutRequestId: randomUUID(),
      loyaltyToken: qr.token,
    };
    await expect(createPosSale({ ...checkout, expectedTotalCents: 7000 })).rejects.toThrow(
      "total cambió",
    );
    expect((await listPosRedemptions(a.id)).items).toHaveLength(0);
    const results = await Promise.allSettled([
      createPosSale(checkout),
      createPosSale({ ...checkout, checkoutRequestId: randomUUID() }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const sale = results.find((r) => r.status === "fulfilled")!;
    if (sale.status !== "fulfilled") throw Error("Expected a successful sale");
    expect(sale.value.totalCents).toBe(8000);
    const entries = await listPosRedemptions(a.id);
    expect(entries.items).toHaveLength(1);
    expect(entries.items[0]).toMatchObject({
      saleId: sale.value.id,
      kind: "COUPON",
      benefitName: "Corte especial",
      pointsSpent: 0,
      discountCents: 2000,
    });
    expect(JSON.stringify(entries)).not.toContain(qr.token);
    expect((await listPosRedemptions(b.id)).items).toHaveLength(0);
    await expect(
      db.execute(
        sql`UPDATE public.loyalty_pos_redemptions SET benefit_name='changed' WHERE sale_id=${sale.value.id}::uuid`,
      ),
    ).rejects.toThrow();
    await expect(
      quotePosReward({ ...c.p, token: qr.token, serviceSubtotalCents: 10000 }),
    ).rejects.toThrow();
    await saveChannels(c.session, c.p, true, false);
    await saveChannels(d.session, d.p, true, false);
    await saveChannels(e.session, e.p, true, false);
    const campaign = {
      requestId: randomUUID(),
      channel: "EMAIL" as const,
      segment: "ALL" as const,
      title: "Novedades",
      body: "Te esperamos",
      sendAfter: null,
    };
    const j = await queueCampaign(a.id, owner.id, campaign);
    expect(await queueCampaign(a.id, owner.id, campaign)).toEqual(j);
    await expect(
      queueCampaign(a.id, owner.id, { ...campaign, requestId: randomUUID() }),
    ).rejects.toThrow();
    await unsubscribeEmail(await unsubscribeToken(a.id, d.p.clientId, d.session.sub));
    expect(await dispatchCampaigns()).toBe(2);
    expect(await dispatchCampaigns()).toBe(0);
    const history = (await campaignOverview(a.id)).campaigns[0];
    expect(history).toMatchObject({ recipients: 2, sandbox: 1, skipped: 1, accepted: 0 });
    expect((await campaignOverview(b.id)).campaigns).toHaveLength(0);
    // Birthday audiences evaluate the intended date and separate explicit consent.
    const tomorrow = new Date(Date.now() + 86400000);
    await db.execute(sql`UPDATE public.tenants SET timezone='UTC' WHERE id=${b.id}::uuid`);
    await db.execute(
      sql`UPDATE public.loyalty_enrollments SET campaign_opt_in=true,birth_month=${tomorrow.getUTCMonth() + 1},birth_day=${tomorrow.getUTCDate()} WHERE tenant_id=${b.id}::uuid AND client_id=${e.p.clientId}::uuid`,
    );
    const birthday = {
      channel: "EMAIL" as const,
      segment: "BIRTHDAY" as const,
      sendAfter: tomorrow.toISOString(),
    };
    expect((await previewCampaign(b.id, birthday)).count).toBe(0);
    await saveChannels(e.session, e.p, true, false, true, true);
    expect((await previewCampaign(b.id, birthday)).count).toBe(1);
    expect((await previewCampaign(a.id, birthday)).count).toBe(0);
    const scheduled = await queueCampaign(b.id, otherOwner.id, {
      ...campaign,
      ...birthday,
      requestId: randomUUID(),
    });
    expect(await dispatchCampaigns()).toBe(0);
    await cancelCampaign(b.id, otherOwner.id, String(scheduled.id));
    expect((await campaignOverview(b.id)).campaigns[0]).toMatchObject({ pending: 0, skipped: 1 });
    // Select a timezone where the current test time is within allowed hours.
    const offset = 12 - new Date().getUTCHours();
    const zone = offset === 0 ? "UTC" : "Etc/GMT" + (offset > 0 ? "-" : "+") + Math.abs(offset);
    await db.execute(sql`UPDATE public.tenants SET timezone=${zone} WHERE id=${b.id}::uuid`);
    vi.stubEnv("LOYALTY_CAMPAIGNS_MODE", "live");
    try {
      const recovery = await queueCampaign(b.id, otherOwner.id, {
        ...campaign,
        segment: "RECOVERY",
        requestId: randomUUID(),
      });
      const transport = vi
        .fn()
        .mockResolvedValueOnce("RETRY")
        .mockResolvedValueOnce("RETRY")
        .mockResolvedValueOnce("RETRY");
      // Pilot must preserve an already queued live campaign without contacting a provider.
      vi.stubEnv("LOYALTY_CAMPAIGNS_MODE", "sandbox");
      expect(await dispatchCampaigns(5, transport)).toBe(0);
      expect(transport).not.toHaveBeenCalled();
      expect(
        (await campaignOverview(b.id)).campaigns.find((c) => c.id === recovery.id),
      ).toMatchObject({ pending: 1, skipped: 0, accepted: 0 });
      vi.stubEnv("LOYALTY_CAMPAIGNS_MODE", "live");
      expect(await dispatchCampaigns(5, transport)).toBe(1);
      expect(await dispatchCampaigns(5, transport)).toBe(0);
      expect(
        (await campaignOverview(b.id)).campaigns.find((c) => c.id === recovery.id),
      ).toMatchObject({ retrying: 1, pending: 1 });
      for (let i = 0; i < 2; i++) {
        await db.execute(
          sql`UPDATE public.loyalty_campaign_deliveries SET next_attempt_at=now()-interval '1 second' WHERE campaign_id=${String(recovery.id)}::uuid`,
        );
        expect(await dispatchCampaigns(5, transport)).toBe(1);
      }
      expect(await dispatchCampaigns(5, transport)).toBe(0);
      expect(transport).toHaveBeenCalledTimes(3);
      expect(
        (await campaignOverview(b.id)).campaigns.find((c) => c.id === recovery.id),
      ).toMatchObject({ failed: 1, pending: 0, uncertain: 0 });
    } finally {
      vi.unstubAllEnvs();
    }
  } finally {
    await db.delete(auditLogs).where(eq(auditLogs.tenantId, a.id));
    await db.delete(tenants).where(eq(tenants.id, a.id));
    await db.delete(tenants).where(eq(tenants.id, b.id));
  }
});
