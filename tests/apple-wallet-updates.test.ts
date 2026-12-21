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
  appleAuthorized,
  appleToken,
  registerAppleCard,
  refreshApplePass,
  registerAppleDevice,
  unregisterAppleDevice,
  listApplePasses,
  processAppleUpdates,
  ApplePushError,
  type AppleConfig,
} from "@/modules/loyalty/apple-wallet";
import { applePassJson } from "@/modules/loyalty/wallet";
import { GET, POST, DELETE } from "@/app/api/wallet/apple/v1/[...parts]/route";
import type { SessionPayload } from "@/lib/auth/jwt";

const config: AppleConfig = {
  passType: "pass.test.barber",
  secret: "local-test-secret-apple-wallet-not-real",
  url: "https://example.invalid",
};
const device = "device-" + randomUUID(),
  token = "ab".repeat(32),
  other = "device-" + randomUUID();
it("binds PassKit authentication to the pass type and serial, voids without QR", () => {
  const id = randomUUID(),
    auth = "ApplePass " + appleToken(config, id);
  expect(appleAuthorized(config, config.passType, id, auth)).toBe(true);
  expect(appleAuthorized(config, config.passType, randomUUID(), auth)).toBe(false);
  expect(appleAuthorized(config, "pass.wrong", id, auth)).toBe(false);
  expect(appleAuthorized(config, config.passType, id, "Bearer " + appleToken(config, id))).toBe(
    false,
  );
  const p = { id, shopName: "Test", balance: 0, url: config.url };
  const pass = applePassJson(p, config.passType, "TEAM", {
    authenticationToken: appleToken(config, id),
    webServiceURL: config.url + "/api/wallet/apple",
    active: false,
  });
  expect(pass).toMatchObject({
    voided: true,
    barcodes: [],
    authenticationToken: appleToken(config, id),
  });
});
it("registers scoped devices, advances update tags, retries, and revokes cards", async () => {
  const tag = randomUUID();
  const [t] = await db
    .insert(tenants)
    .values({ slug: "apple-" + tag, name: "Apple shop" })
    .returning();
  const [o] = await db
    .insert(users)
    .values({
      tenantId: t.id,
      role: "OWNER",
      email: "owner-" + tag + "@example.invalid",
      fullName: "Owner",
      passwordHash: "fixture",
    })
    .returning();
  const email = tag + "@example.invalid";
  const [u] = await db
    .insert(users)
    .values({ role: "CLIENT", email, fullName: "Client", passwordHash: "fixture" })
    .returning();
  const [c] = await db
    .insert(clients)
    .values({ tenantId: t.id, userId: u.id, email, phone: "123", fullName: "Client" })
    .returning();
  const p = { tenantId: t.id, clientId: c.id },
    s: SessionPayload = {
      sub: u.id,
      email,
      fullName: "Client",
      role: "CLIENT",
      tenantId: null,
      twoFactorVerified: true,
    };
  try {
    await configureProgram(t.id, o.id, {
      isActive: true,
      mode: "SPEND",
      points: 1,
      spendStepCents: 10000,
    });
    await db
      .insert(clientEmailVerifications)
      .values({
        userId: u.id,
        email,
        nonce: randomUUID(),
        sentAt: new Date(),
        expiresAt: new Date(Date.now() + 60000),
        verifiedAt: new Date(),
      });
    await db.insert(clientHistoryClaims).values({ ...p, userId: u.id, email, status: "APPROVED" });
    await db.insert(loyaltyEnrollments).values(p);
    const id = await registerAppleCard(s, p, config);
    expect(await registerAppleCard(s, p, config)).toBe(id);
    await expect(registerAppleCard({ ...s, sub: randomUUID() }, p, config)).rejects.toThrow();
    expect(await refreshApplePass(config, id)).toMatchObject({ active: true, balance: 0 });
    expect(await registerAppleDevice(config, id, device, token)).toBe(201);
    expect(await registerAppleDevice(config, id, device, token)).toBe(200);
    expect(await registerAppleDevice(config, id, other, "cd".repeat(32))).toBe(201);
    const list = await listApplePasses(config, device, "0");
    expect(list?.serialNumbers).toEqual([id]);
    expect(await listApplePasses(config, device, list!.lastUpdated)).toBeNull();
    expect(await listApplePasses(config, "unknown-" + randomUUID(), "0")).toBeNull();
    expect(await listApplePasses({ ...config, passType: "pass.wrong" }, device, "0")).toBeNull();
    const rows = (
      await db.execute(
        sql`SELECT push_ciphertext,device_hash FROM public.loyalty_apple_registrations WHERE pass_id=${id}::uuid`,
      )
    ).rows;
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(JSON.stringify(rows)).not.toContain(device);
    const send = vi
      .fn<(token: string, type: string) => Promise<void>>()
      .mockResolvedValue(undefined);
    expect(await processAppleUpdates(config, send)).toMatchObject({ sent: 2 });
    expect(await processAppleUpdates(config, send)).toMatchObject({ sent: 0 });
    await db.execute(
      sql`INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason) VALUES(${t.id}::uuid,${c.id}::uuid,'BONUS',7,'test')`,
    );
    send.mockRejectedValueOnce(new ApplePushError("HTTP_429", true));
    expect(await processAppleUpdates(config, send)).toMatchObject({ failed: 1, sent: 1 });
    expect(await refreshApplePass(config, id)).toMatchObject({ active: true, balance: 7 });
    const updated = await listApplePasses(config, device, list!.lastUpdated);
    expect(updated?.serialNumbers).toEqual([id]);
    expect(BigInt(updated!.lastUpdated)).toBeGreaterThan(BigInt(list!.lastUpdated));
    await db.execute(
      sql`UPDATE public.loyalty_apple_registrations SET next_attempt_at=now() WHERE pass_id=${id}::uuid`,
    );
    send.mockRejectedValueOnce(new ApplePushError("HTTP_410", false, true));
    expect(await processAppleUpdates(config, send)).toMatchObject({ removed: 1 });
    await db.execute(
      sql`DELETE FROM public.loyalty_wallet_cards WHERE tenant_id=${t.id}::uuid AND client_id=${c.id}::uuid`,
    );
    expect(await processAppleUpdates(config, send)).toMatchObject({ sent: 1 });
    expect(await refreshApplePass(config, id)).toMatchObject({ active: false, balance: 0 });
    await unregisterAppleDevice(config, id, device);
    await unregisterAppleDevice(config, id, other);
    expect(await listApplePasses(config, device, "0")).toBeNull();
    // Protocol rejects forged tokens before accessing the database or signing.
    for (const [k, v] of Object.entries({
      LOYALTY_WALLET_ENABLED: "true",
      APPLE_WALLET_SYNC_MODE: "live",
      APPLE_WALLET_AUTH_SECRET: config.secret,
      APPLE_WALLET_PASS_TYPE_ID: config.passType,
      APPLE_WALLET_TEAM_ID: "TEST",
      APPLE_WALLET_CERT_PEM: "fake",
      APPLE_WALLET_KEY_PEM: "fake",
      APPLE_WALLET_WWDR_PEM: "fake",
      APP_URL: config.url,
    }))
      vi.stubEnv(k, v);
    const ctx = {
      params: Promise.resolve({ parts: ["devices", device, "registrations", config.passType, id] }),
    };
    expect(
      (
        await POST(
          new Request(config.url, { method: "POST", body: JSON.stringify({ pushToken: token }) }),
          ctx,
        )
      ).status,
    ).toBe(401);
    const auth = { Authorization: "ApplePass " + appleToken(config, id) };
    expect(
      (
        await POST(
          new Request(config.url, {
            method: "POST",
            headers: auth,
            body: JSON.stringify({ pushToken: token }),
          }),
          ctx,
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await GET(new Request(config.url), {
          params: Promise.resolve({ parts: ["devices", device, "registrations", config.passType] }),
        })
      ).status,
    ).toBe(200);
    expect(
      (await DELETE(new Request(config.url, { method: "DELETE", headers: auth }), ctx)).status,
    ).toBe(200);
  } finally {
    vi.unstubAllEnvs();
    await db.execute(sql`DELETE FROM public.loyalty_apple_passes WHERE tenant_id=${t.id}::uuid`);
    await db.delete(auditLogs).where(eq(auditLogs.tenantId, t.id));
    await db.delete(tenants).where(eq(tenants.id, t.id));
    await db.delete(users).where(eq(users.id, u.id));
  }
});
