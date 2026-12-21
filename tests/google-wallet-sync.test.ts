import { generateKeyPairSync, randomUUID } from "node:crypto";
import { jwtVerify } from "jose";
import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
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
  GoogleWalletProvider,
  GoogleSyncError,
  processGoogleWalletJobs,
  registerGoogleCard,
  saveGoogleLink,
  type GoogleConfig,
  type WalletState,
} from "@/modules/loyalty/google-wallet";
import { eq } from "drizzle-orm";
import type { SessionPayload } from "@/lib/auth/jwt";
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const config: GoogleConfig = {
  issuer: "123456",
  classId: "123456.test",
  email: "test@example.invalid",
  key: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  url: "https://example.invalid/dashboard/client",
};
const state: WalletState = { state: "ACTIVE", shopName: "Test", balance: 20, cardId: randomUUID() };
function objectResponse(id: string, extra: Record<string, unknown> = {}) {
  return Response.json({
    id, state: "ACTIVE", classId: config.classId,
    loyaltyPoints: { balance: { int: state.balance } },
    barcode: { value: "BARBERTHEUS-CARD:" + state.cardId },
    ...extra,
  });
}
it("uses OAuth, patches, creates only on 404, handles conflict and signs reference-only save links", async () => {
  const id = config.issuer + ".bt_test";
  const mock = vi.fn<typeof fetch>();
  mock.mockResolvedValueOnce(Response.json({ access_token: "fake", expires_in: 3600 }));
  mock.mockResolvedValueOnce(new Response(null, { status: 404 }));
  mock.mockResolvedValueOnce(new Response(null, { status: 409 }));
  mock.mockResolvedValueOnce(objectResponse(id));
  const provider = new GoogleWalletProvider(config, mock);
  await provider.sync(id, state);
  expect(mock.mock.calls.map((c) => c[1]?.method)).toEqual(["POST", "PATCH", "POST", "PATCH"]);
  const assertion = (mock.mock.calls[0][1]?.body as URLSearchParams).get("assertion")!;
  const verified = await jwtVerify(assertion, keys.publicKey, {
    audience: "https://oauth2.googleapis.com/token",
    issuer: config.email,
  });
  expect(verified.payload.scope).toBe("https://www.googleapis.com/auth/wallet_object.issuer");
  expect(JSON.parse(String(mock.mock.calls[2][1]?.body))).toMatchObject({
    id,
    classId: config.classId,
    loyaltyPoints: { balance: { int: 20 } },
  });
  const link = await saveGoogleLink(config, id);
  const token = await jwtVerify(link.split("/").pop()!, keys.publicKey, {
    issuer: config.email,
    audience: "google",
  });
  expect(token.payload.payload).toEqual({ loyaltyObjects: [{ id }] });
  mock.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await provider.sync(id, { ...state, state: "INACTIVE", balance: 0, cardId: null });
  expect(mock).toHaveBeenCalledTimes(5);
  mock.mockResolvedValueOnce(new Response("private diagnostic", { status: 429 }));
  await expect(provider.sync(id, state)).rejects.toMatchObject({
    code: "HTTP_429",
    retryable: true,
  });
});
it("accepts the documented legacy state alias without recreating the pass", async () => {
  const id = config.issuer + ".bt_test";
  const mock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "fake", expires_in: 3600 }))
    .mockResolvedValueOnce(objectResponse(id, { state: "active" }));
  await new GoogleWalletProvider(config, mock).sync(id, state);
  expect(mock).toHaveBeenCalledTimes(2);
});
it("verifies partial successful writes with GET before marking the pass synced", async () => {
  const id = config.issuer + ".bt_test";
  const mock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "fake", expires_in: 3600 }))
    .mockResolvedValueOnce(Response.json({ id }))
    .mockResolvedValueOnce(objectResponse(id));
  await new GoogleWalletProvider(config, mock).sync(id, state);
  expect(mock.mock.calls.map(c => c[1]?.method)).toEqual(["POST", "PATCH", "GET"]);
});
it.each<[Record<string, unknown>, string]>([
  [{ id: "other" }, "OBJECT_ID_MISMATCH"],
  [{ state: "INACTIVE" }, "OBJECT_STATE_MISMATCH"],
  [{ loyaltyPoints: { balance: { int: 0 } } }, "OBJECT_BALANCE_MISMATCH"],
])("rejects a mismatched remote object (%s)", async (extra, code) => {
  const id = config.issuer + ".bt_test";
  const mock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "fake", expires_in: 3600 }))
    .mockResolvedValueOnce(objectResponse(id, extra))
    .mockResolvedValueOnce(objectResponse(id, extra));
  await expect(new GoogleWalletProvider(config, mock).sync(id, state)).rejects.toMatchObject({ code, retryable: true });
  expect(mock.mock.calls.map(c => c[1]?.method)).toEqual(["POST", "PATCH", "GET"]);
});
it("recreates a missing active object using the same ID and handles a concurrent insert", async () => {
  const id = config.issuer + ".bt_test";
  const mock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "fake", expires_in: 3600 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(objectResponse(id));
  await new GoogleWalletProvider(config, mock).sync(id, state);
  expect(mock.mock.calls.map(c => c[1]?.method)).toEqual(["POST", "PATCH", "GET", "POST", "PATCH"]);
  expect(JSON.parse(String(mock.mock.calls[3][1]?.body)).id).toBe(id);
});
it("isolates membership, deduplicates jobs, preserves concurrent revisions, retries and revokes deleted cards", async () => {
  const tag = randomUUID();
  const [t] = await db
    .insert(tenants)
    .values({ slug: "wallet-" + tag, name: "Wallet" })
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
  const p = { tenantId: t.id, clientId: c.id };
  const s: SessionPayload = {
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
    await db.insert(clientEmailVerifications).values({
      userId: u.id,
      email,
      nonce: randomUUID(),
      sentAt: new Date(),
      expiresAt: new Date(Date.now() + 60000),
      verifiedAt: new Date(),
    });
    await db.insert(clientHistoryClaims).values({ ...p, userId: u.id, email, status: "APPROVED" });
    await db.insert(loyaltyEnrollments).values(p);
    const id = await registerGoogleCard(s, p, config);
    expect(await registerGoogleCard(s, p, config)).toBe(id);
    await expect(registerGoogleCard({ ...s, sub: randomUUID() }, p, config)).rejects.toThrow();
    const row = async () =>
      (await db.execute(sql`SELECT * FROM public.loyalty_google_sync WHERE id=${id}::uuid`))
        .rows[0];
    const due = () =>
      db.execute(
        sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now() WHERE id=${id}::uuid`,
      );
    const provider = {
      sync: vi.fn<(id: string, state: WalletState) => Promise<void>>().mockResolvedValue(undefined),
    };
    provider.sync.mockImplementationOnce(async () => {
      expect(await processGoogleWalletJobs(config, provider, 1, id)).toEqual({
        synced: 0,
        failed: 0,
        retried: 0,
      });
      await db.execute(
        sql`INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason) VALUES(${t.id}::uuid,${c.id}::uuid,'BONUS',5,'test')`,
      );
    });
    expect(await processGoogleWalletJobs(config, provider, 1, id)).toMatchObject({ synced: 1 });
    expect(await row()).toMatchObject({ status: "PENDING" });
    expect(await processGoogleWalletJobs(config, provider, 1, id)).toMatchObject({ synced: 1 });
    expect(await row()).toMatchObject({ status: "SYNCED", last_state: "ACTIVE", last_balance: 5 });
    await due();
    provider.sync.mockRejectedValueOnce(new GoogleSyncError("HTTP_429", true));
    expect(await processGoogleWalletJobs(config, provider, 1, id)).toMatchObject({ retried: 1 });
    expect(await row()).toMatchObject({ status: "PENDING", last_error: "HTTP_429" });
    expect(await processGoogleWalletJobs(config, provider, 1, id)).toMatchObject({ synced: 0 });
    await db.execute(
      sql`DELETE FROM public.loyalty_wallet_cards WHERE tenant_id=${t.id}::uuid AND client_id=${c.id}::uuid`,
    );
    expect(await row()).toMatchObject({ status: "PENDING", card_id: null });
    expect(await processGoogleWalletJobs(config, provider, 1, id)).toMatchObject({ synced: 1 });
    expect(provider.sync.mock.lastCall?.[1]).toMatchObject({
      state: "INACTIVE",
      balance: 0,
      cardId: null,
    });
    expect(await row()).toMatchObject({ status: "SYNCED", card_id: null, last_state: "INACTIVE" });
  } finally {
    await db.execute(sql`DELETE FROM public.loyalty_google_sync WHERE tenant_id=${t.id}::uuid`);
    await db.delete(auditLogs).where(eq(auditLogs.tenantId, t.id));
    await db.delete(tenants).where(eq(tenants.id, t.id));
    await db.delete(users).where(eq(users.id, u.id));
  }
});
