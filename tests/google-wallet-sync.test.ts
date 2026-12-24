import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { jwtVerify } from "jose";
import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { db, pool } from "@/db";
import { readContinuity } from "@/lib/observability/continuity";
import {
  tenants,
  users,
  clients,
  loyaltyEnrollments,
  clientEmailVerifications,
  clientHistoryClaims,
  auditLogs,
  saasPlans,
  saasSubscriptions,
  loyaltyPrograms,
  loyaltyRewards,
} from "@/db/schema";
import { configureProgram } from "@/modules/loyalty/service";
import { awardLoyaltyPoints, redeemLoyaltyReward } from "@/modules/marketing/service";
import { expireBalance } from "@/modules/loyalty/pos";
import {
  GoogleWalletProvider,
  issueGoogleWallet,
  GoogleSyncError,
  processGoogleWalletJobs as guardedQueue,
  registerGoogleCard,
  saveGoogleLink,
  type GoogleConfig,
  type WalletState,
} from "@/modules/loyalty/google-wallet";
import { eq } from "drizzle-orm";
import { getJwtSecretString, type SessionPayload } from "@/lib/auth/jwt";
import { signRecordedSession } from "./helpers/recorded-session";
import { POST as issueWallet, DELETE as revokeWallet } from "@/app/api/client/loyalty/wallet/route";
import { GET as walletCron } from "@/app/api/cron/google-wallet/route";

import { walletIssuerKey } from "@/modules/loyalty/google-wallet-guard";
import * as walletGuard from "@/modules/loyalty/google-wallet-guard";

// Historical queue-mechanics tests deliberately bypass the circuit in test mode;
// route and new guard integration tests use the real admission path.
const processGoogleWalletJobs = (
  c: Parameters<typeof guardedQueue>[0],
  provider: Parameters<typeof guardedQueue>[1],
  limit?: number,
  onlyId?: string,
) => guardedQueue(c, provider, limit, onlyId, null);
const resetGuard = () =>
  db.execute(
    sql`DELETE FROM public.loyalty_google_issuer_guard WHERE issuer_key=${walletIssuerKey(config.issuer)}`,
  );

const cookie = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "vorantheus_session" && cookie.value ? { value: cookie.value } : undefined,
  }),
}));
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
    id,
    state: "ACTIVE",
    classId: config.classId,
    loyaltyPoints: { balance: { int: state.balance } },
    barcode: { type: "QR_CODE", value: "BARBERTHEUS-CARD:" + state.cardId },
    accountName: state.shopName,
    linksModuleData: { uris: [{ id: "portal", uri: config.url }] },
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
  const mock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "fake", expires_in: 3600 }))
    .mockResolvedValueOnce(objectResponse(id, { state: "active" }));
  await new GoogleWalletProvider(config, mock).sync(id, state);
  expect(mock).toHaveBeenCalledTimes(2);
});
it("verifies partial successful writes with GET before marking the pass synced", async () => {
  const id = config.issuer + ".bt_test";
  const mock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "fake", expires_in: 3600 }))
    .mockResolvedValueOnce(Response.json({ id }))
    .mockResolvedValueOnce(objectResponse(id));
  await new GoogleWalletProvider(config, mock).sync(id, state);
  expect(mock.mock.calls.map((c) => c[1]?.method)).toEqual(["POST", "PATCH", "GET"]);
});
it.each<[Record<string, unknown>, string]>([
  [{ id: "other" }, "OBJECT_ID_MISMATCH"],
  [{ state: "INACTIVE" }, "OBJECT_STATE_MISMATCH"],
  [{ loyaltyPoints: { balance: { int: 0 } } }, "OBJECT_BALANCE_MISMATCH"],
  [
    { barcode: { type: "TEXT_ONLY", value: "BARBERTHEUS-CARD:" + state.cardId } },
    "OBJECT_BARCODE_MISMATCH",
  ],
  [{ accountName: "wrong business" }, "OBJECT_ACCOUNT_NAME_MISMATCH"],
  [
    { linksModuleData: { uris: [{ id: "portal", uri: "https://other.invalid" }] } },
    "OBJECT_PORTAL_LINK_MISMATCH",
  ],
  [
    {
      linksModuleData: {
        uris: [
          { id: "portal", uri: config.url },
          { id: "portal", uri: config.url },
        ],
      },
    },
    "OBJECT_PORTAL_LINK_MISMATCH",
  ],
])("rejects a mismatched remote object (%s)", async (extra, code) => {
  const id = config.issuer + ".bt_test";
  const mock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "fake", expires_in: 3600 }))
    .mockResolvedValueOnce(objectResponse(id, extra))
    .mockResolvedValueOnce(objectResponse(id, extra));
  await expect(new GoogleWalletProvider(config, mock).sync(id, state)).rejects.toMatchObject({
    code,
    retryable: true,
  });
  expect(mock.mock.calls.map((c) => c[1]?.method)).toEqual(["POST", "PATCH", "GET"]);
});
it("recreates a missing active object using the same ID and handles a concurrent insert", async () => {
  const id = config.issuer + ".bt_test";
  const mock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "fake", expires_in: 3600 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(objectResponse(id));
  await new GoogleWalletProvider(config, mock).sync(id, state);
  expect(mock.mock.calls.map((c) => c[1]?.method)).toEqual([
    "POST",
    "PATCH",
    "GET",
    "POST",
    "PATCH",
  ]);
  expect(JSON.parse(String(mock.mock.calls[3][1]?.body)).id).toBe(id);
});
async function withGoogleFixture(
  run: (fixture: {
    t: typeof tenants.$inferSelect;
    owner: typeof users.$inferSelect;
    s: SessionPayload;
    p: { tenantId: string; clientId: string };
  }) => Promise<void>,
) {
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
    await run({ t, owner: o, s, p });
  } finally {
    await db.execute(
      sql`DELETE FROM public.auth_login_attempts WHERE identifier=${walletQuotaKey(u.id)}`,
    );
    await db.execute(sql`DELETE FROM public.loyalty_google_sync WHERE tenant_id=${t.id}::uuid`);
    await db.delete(auditLogs).where(eq(auditLogs.tenantId, t.id));
    await db.delete(tenants).where(eq(tenants.id, t.id));
    await db.delete(users).where(eq(users.id, u.id));
  }
}

it("isolates membership, deduplicates jobs, preserves concurrent revisions, retries and revokes deleted cards", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    const c = { id: p.clientId };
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
    expect(await processGoogleWalletJobs(config, provider, 1, id)).toMatchObject({
      synced: 0,
      retried: 1,
    });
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
  });
});

it.each([new GoogleSyncError("HTTP_429", true), new GoogleSyncError("HTTP_403", false)])(
  "preserves a newer revocation on terminal failure (%s)",
  async (error) => {
    await withGoogleFixture(async ({ s, p }) => {
      const id = await registerGoogleCard(s, p, config);
      const provider = {
        sync: vi
          .fn<(id: string, state: WalletState) => Promise<void>>()
          .mockResolvedValue(undefined),
      };
      await processGoogleWalletJobs(config, provider, 1, id);
      await db.execute(
        sql`UPDATE public.loyalty_google_sync SET attempts=7,next_attempt_at=now() WHERE id=${id}::uuid`,
      );
      provider.sync.mockImplementationOnce(async () => {
        await db.execute(
          sql`DELETE FROM public.loyalty_wallet_cards WHERE tenant_id=${p.tenantId}::uuid AND client_id=${p.clientId}::uuid`,
        );
        throw error;
      });
      expect(await processGoogleWalletJobs(config, provider, 1, id)).toEqual({
        synced: 0,
        failed: 0,
        retried: 1,
      });
      const row = async () =>
        (await db.execute(sql`SELECT * FROM public.loyalty_google_sync WHERE id=${id}::uuid`))
          .rows[0];
      expect(await row()).toMatchObject({
        status: "PENDING",
        card_id: null,
        attempts: 0,
        last_state: "ACTIVE",
      });
      expect(await processGoogleWalletJobs(config, provider, 1, id)).toMatchObject({ synced: 1 });
      expect(provider.sync.mock.lastCall?.[1]).toMatchObject({
        state: "INACTIVE",
        cardId: null,
        balance: 0,
      });
      expect(await row()).toMatchObject({ status: "SYNCED", last_state: "INACTIVE" });
    });
  },
);

it("serializes provider writes across an expired lease and immediately reconciles the revocation", async () => {
  await withGoogleFixture(async ({ s, p }) => {
    const id = await registerGoogleCard(s, p, config);
    let remote: WalletState | undefined;
    const competing = {
      sync: vi
        .fn<(id: string, state: WalletState) => Promise<void>>()
        .mockImplementation(async (_, current) => {
          remote = current;
        }),
    };
    const older = {
      sync: vi
        .fn<(id: string, state: WalletState) => Promise<void>>()
        .mockImplementation(async (_, current) => {
          await db.execute(
            sql`DELETE FROM public.loyalty_wallet_cards WHERE tenant_id=${p.tenantId}::uuid AND client_id=${p.clientId}::uuid`,
          );
          await db.execute(
            sql`UPDATE public.loyalty_google_sync SET lease_until=now()-interval '1 second' WHERE id=${id}::uuid`,
          );
          expect(await processGoogleWalletJobs(config, competing, 1, id)).toEqual({
            synced: 0,
            failed: 0,
            retried: 0,
          });
          expect(competing.sync).not.toHaveBeenCalled();
          remote = current;
        }),
    };
    expect(await processGoogleWalletJobs(config, older, 1, id)).toEqual({
      synced: 0,
      failed: 0,
      retried: 1,
    });
    const row = async () =>
      (await db.execute(sql`SELECT * FROM public.loyalty_google_sync WHERE id=${id}::uuid`))
        .rows[0];
    expect(await row()).toMatchObject({
      status: "PENDING",
      card_id: null,
      last_error: "REMOTE_WRITE_UNCERTAIN",
    });
    expect(remote?.state).toBe("ACTIVE");
    expect(await processGoogleWalletJobs(config, competing, 1, id)).toMatchObject({ synced: 1 });
    expect(remote?.state).toBe("INACTIVE");
    expect(await row()).toMatchObject({
      status: "SYNCED",
      last_state: "INACTIVE",
      card_id: null,
      last_error: null,
    });
    // A lost lease also schedules a bounded follow-up instead of trusting the
    // remote state for a full day after an ambiguous write.
    const reconciled = await row();
    expect(new Date(String(reconciled.next_attempt_at)).getTime() - Date.now()).toBeLessThan(
      60_000,
    );
    await db.execute(
      sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now() WHERE id=${id}::uuid`,
    );
    expect(await processGoogleWalletJobs(config, competing, 1, id)).toMatchObject({ synced: 1 });
    expect(new Date(String((await row()).next_attempt_at)).getTime() - Date.now()).toBeGreaterThan(
      23 * 60 * 60 * 1000,
    );
  });
});

it("reopens verifier failures only after cooldown without reopening credential or permission failures", async () => {
  await withGoogleFixture(async ({ s, p }) => {
    const id = await registerGoogleCard(s, p, config);
    const row = async () =>
      (await db.execute(sql`SELECT * FROM public.loyalty_google_sync WHERE id=${id}::uuid`))
        .rows[0];
    const fail = (error: string, due: boolean) =>
      db.execute(
        sql`UPDATE public.loyalty_google_sync SET status='FAILED',attempts=8,last_error=${error},next_attempt_at=now()+${due ? -1 : 60}*interval '1 minute' WHERE id=${id}::uuid`,
      );
    await fail("OBJECT_STATE_MISMATCH", false);
    expect(await registerGoogleCard(s, p, config)).toBe(id);
    expect(await row()).toMatchObject({ status: "FAILED", attempts: 8 });
    for (const error of ["OBJECT_STATE_MISMATCH", "INVALID_OBJECT_RESPONSE"]) {
      await fail(error, true);
      expect(await registerGoogleCard(s, p, config)).toBe(id);
      expect(await row()).toMatchObject({ status: "PENDING", attempts: 0 });
    }
    for (const error of ["INVALID_KEY", "HTTP_403"]) {
      await fail(error, true);
      expect(await registerGoogleCard(s, p, config)).toBe(id);
      expect(await row()).toMatchObject({ status: "FAILED", attempts: 8, last_error: error });
    }
  });
});

// F05.01.03: real route, recorded sessions, PostgreSQL and RSA; no network.
// The only transport is this strict in-memory protocol double. Even a mistyped
// URL never falls through to global network I/O.
const qaConfig = { ...config, email: "wallet@fixture-qa.iam.gserviceaccount.com" };
const oauthUrl = "https://oauth2.googleapis.com/token";
const apiUrl = "https://walletobjects.googleapis.com/walletobjects/v1/loyaltyObject";
type RemoteObject = Record<string, unknown>;
async function withIssuanceTransport(
  run: (sim: {
    objects: Map<string, RemoteObject>;
    calls: { method: string; url: string }[];
    afterCreate?: () => Promise<void>;
    loseCreateResponse?: boolean;
    oauthStatus?: number;
  }) => Promise<void>,
) {
  const sim: Parameters<typeof run>[0] = { objects: new Map(), calls: [] };
  const unexpected: string[] = [];
  const fake = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input),
      method = init?.method ?? "";
    sim.calls.push({ url, method });
    if (url === oauthUrl && method === "POST") {
      const assertion = (init?.body as URLSearchParams).get("assertion")!;
      const verified = await jwtVerify(assertion, keys.publicKey, {
        issuer: qaConfig.email,
        audience: oauthUrl,
        algorithms: ["RS256"],
      });
      expect(verified.payload.scope).toBe("https://www.googleapis.com/auth/wallet_object.issuer");
      if (sim.oauthStatus)
        return new Response("fixture-private-diagnostic", { status: sim.oauthStatus });
      return Response.json({ access_token: "fixture-access-token", expires_in: 3600 });
    }
    if (
      (url === apiUrl || url.startsWith(apiUrl + "/")) &&
      new Headers(init?.headers).get("authorization") === "Bearer fixture-access-token"
    ) {
      if (url === apiUrl && method === "POST") {
        const body = JSON.parse(String(init?.body)) as RemoteObject;
        const id = String(body.id);
        if (sim.objects.has(id)) return new Response(null, { status: 409 });
        sim.objects.set(id, body);
        await sim.afterCreate?.();
        if (sim.loseCreateResponse) throw new Error("fixture-private-diagnostic");
        return Response.json(body);
      }
      const id = decodeURIComponent(url.slice(apiUrl.length + 1));
      const existing = sim.objects.get(id);
      if (["PATCH", "GET"].includes(method)) {
        if (!existing) return new Response(null, { status: 404 });
        const data =
          method === "PATCH" ? { ...existing, ...JSON.parse(String(init?.body)) } : existing;
        sim.objects.set(id, data);
        return Response.json(data);
      }
    }
    unexpected.push(method + " unexpected transport target");
    throw new Error("Unexpected fixture transport");
  });
  await resetGuard();
  vi.stubGlobal("fetch", fake);
  try {
    // The live code branch is selected only inside this process, after installing
    // the fake fetch. All credentials are generated in this test, never loaded.
    vi.stubEnv("LOYALTY_WALLET_ENABLED", "true");
    vi.stubEnv("GOOGLE_WALLET_SYNC_MODE", "live");
    vi.stubEnv("GOOGLE_WALLET_ISSUER_ID", qaConfig.issuer);
    vi.stubEnv("GOOGLE_WALLET_CLASS_ID", qaConfig.classId);
    vi.stubEnv("GOOGLE_WALLET_SERVICE_EMAIL", qaConfig.email);
    vi.stubEnv("GOOGLE_WALLET_PRIVATE_KEY", qaConfig.key);
    vi.stubEnv("APP_URL", "https://example.invalid");
    await run(sim);
    expect(unexpected).toEqual([]);
  } finally {
    cookie.value = "";
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await resetGuard();
  }
}
const walletRequest = (p: object, origin = "https://example.invalid") =>
  new Request("https://example.invalid/api/client/loyalty/wallet", {
    method: "POST",
    headers: { "Content-Type": "application/json", origin },
    body: JSON.stringify({ ...p, provider: "google" }),
  });
async function issuanceRows(tenantId: string) {
  return (
    await db.execute(
      sql`SELECT * FROM public.loyalty_google_sync WHERE tenant_id=${tenantId}::uuid`,
    )
  ).rows;
}
async function referenceFrom(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = await response.json();
  expect(Object.keys(body)).toEqual(["url"]);
  const url = new URL(body.url);
  expect(url.origin).toBe("https://pay.google.com");
  expect(url.pathname).toMatch(/^\/gp\/v\/save\/[\w.-]+$/);
  const { payload } = await jwtVerify(url.pathname.split("/").pop()!, keys.publicKey, {
    issuer: qaConfig.email,
    audience: "google",
    algorithms: ["RS256"],
  });
  expect(payload.typ).toBe("savetowallet");
  expect(payload.origins).toEqual(["https://example.invalid"]);
  expect(payload.exp! - payload.iat!).toBe(600);
  const id = (payload.payload as { loyaltyObjects: { id: string }[] }).loyaltyObjects[0].id;
  expect(payload.payload).toEqual({ loyaltyObjects: [{ id }] });
  return id;
}

it("F05.01.03 issues a verified reference from the actual route and reuses it across concurrent requests", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    await db.execute(sql`INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason)
      VALUES(${p.tenantId}::uuid,${p.clientId}::uuid,'BONUS',25,'fixture issuance')`);
    await withIssuanceTransport(async (sim) => {
      cookie.value = await signRecordedSession(s);
      const responses = await Promise.all(
        Array.from({ length: 5 }, () => issueWallet(walletRequest(p))),
      );
      expect(responses.some((r) => r.status === 200)).toBe(true);
      for (const response of responses.filter((r) => r.status !== 200)) {
        expect(response.status).toBe(503);
        expect(await response.json()).not.toHaveProperty("url");
      }
      const rows = await issuanceRows(t.id);
      expect(rows).toHaveLength(1);
      const [row] = rows;
      expect(row).toMatchObject({ status: "SYNCED", last_state: "ACTIVE", last_balance: 25 });
      expect(row.synced_version).toBe(row.desired_version);
      const id = qaConfig.issuer + ".bt_" + row.id;
      for (const response of responses.filter((r) => r.status === 200))
        expect(await referenceFrom(response)).toBe(id);
      expect(await referenceFrom(await issueWallet(walletRequest(p)))).toBe(id);
      expect(sim.objects.size).toBe(1);
      expect(sim.calls.filter((c) => c.url === apiUrl && c.method === "POST")).toHaveLength(1);
      expect(sim.objects.get(id)).toMatchObject({
        id,
        accountId: id,
        classId: qaConfig.classId,
        accountName: t.name,
        state: "ACTIVE",
        loyaltyPoints: { balance: { int: 25 } },
        barcode: { type: "QR_CODE", value: "BARBERTHEUS-CARD:" + row.card_id },
        linksModuleData: { uris: [{ uri: qaConfig.url }] },
      });
      expect(JSON.stringify(sim.objects.get(id))).not.toContain(s.email);
    });
  });
});

it("F05.01.03 denies unauthenticated, wrong role, wrong origin, foreign member and disabled flag before transport", async () => {
  await withGoogleFixture(async ({ t, owner, s, p }) => {
    await withGoogleFixture(async ({ p: foreign }) => {
      await withIssuanceTransport(async (sim) => {
        expect((await issueWallet(walletRequest(p))).status).toBe(401);
        cookie.value = await signRecordedSession({
          sub: owner.id,
          email: owner.email,
          fullName: owner.fullName,
          role: owner.role,
          tenantId: t.id,
          twoFactorVerified: true,
        });
        expect((await issueWallet(walletRequest(p))).status).toBe(403);
        cookie.value = await signRecordedSession(s);
        expect((await issueWallet(walletRequest(p, "https://foreign.invalid"))).status).toBe(403);
        expect((await issueWallet(walletRequest({ ...p, clientId: "invalid" }))).status).toBe(400);
        expect((await issueWallet(walletRequest(foreign))).status).toBe(503);
        vi.stubEnv("LOYALTY_WALLET_ENABLED", "false");
        expect((await issueWallet(walletRequest(p))).status).toBe(503);
        expect(sim.calls).toHaveLength(0);
        expect(await issuanceRows(t.id)).toEqual([]);
        expect(await issuanceRows(foreign.tenantId)).toEqual([]);
      });
    });
  });
});

it("F05.01.03 recovers a lost create response without a second object or leaking provider details", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    await withIssuanceTransport(async (sim) => {
      cookie.value = await signRecordedSession(s);
      sim.loseCreateResponse = true;
      const failure = await issueWallet(walletRequest(p));
      expect(failure.status).toBe(503);
      const failureBody = await failure.text();
      expect(failureBody).not.toContain("fixture-private-diagnostic");
      expect(JSON.parse(failureBody)).not.toHaveProperty("url");
      const [row] = await issuanceRows(t.id);
      expect(row).toMatchObject({ status: "PENDING", last_error: "NETWORK" });
      expect(sim.objects.size).toBe(1);
      const count = sim.calls.length;
      expect((await issueWallet(walletRequest(p))).status).toBe(503);
      expect(sim.calls).toHaveLength(count);
      await db.execute(
        sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now() WHERE id=${row.id}::uuid`,
      );
      sim.loseCreateResponse = false;
      expect(await referenceFrom(await issueWallet(walletRequest(p)))).toBe(
        qaConfig.issuer + ".bt_" + row.id,
      );
      expect(sim.objects.size).toBe(1);
      expect(sim.calls.filter((c) => c.url === apiUrl && c.method === "POST")).toHaveLength(1);
    });
  });
});

it("F05.01.03 rejects issuance if the plan loses Wallet access while the provider is processing", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    const [plan] = await db
      .insert(saasPlans)
      .values({
        code: "qa-" + randomUUID(),
        name: "QA no Wallet",
        featureFlagsJson: { loyalty_wallet: false },
      })
      .returning();
    try {
      await withIssuanceTransport(async (sim) => {
        cookie.value = await signRecordedSession(s);
        sim.afterCreate = async () => {
          await db.update(tenants).set({ planId: plan.id }).where(eq(tenants.id, t.id));
        };
        const result = await issueWallet(walletRequest(p));
        expect(result.status).toBe(503);
        expect(await result.json()).not.toHaveProperty("url");
        expect(sim.objects.size).toBe(1);
        const count = sim.calls.length;
        expect((await issueWallet(walletRequest(p))).status).toBe(403);
        expect(sim.calls).toHaveLength(count);
        await expect(issueGoogleWallet(s, p)).rejects.toThrow();
        expect(sim.calls).toHaveLength(count);
      });
    } finally {
      await db.update(tenants).set({ planId: null }).where(eq(tenants.id, t.id));
      await db.delete(saasPlans).where(eq(saasPlans.id, plan.id));
    }
  });
});

it("F05.01.04 synchronizes real ledger awards, idempotent redemption, reversal and expiry without crossing tenants", async () => {
  await withGoogleFixture(async ({ t, owner, s, p }) => {
    await withGoogleFixture(async ({ t: other, s: otherS, p: otherP }) => {
      await withIssuanceTransport(async (sim) => {
        const provider = new GoogleWalletProvider(qaConfig);
        const id = await registerGoogleCard(s, p, qaConfig);
        const otherId = await registerGoogleCard(otherS, otherP, qaConfig);
        const objectId = qaConfig.issuer + ".bt_" + id;
        const otherObjectId = qaConfig.issuer + ".bt_" + otherId;
        const sync = () => processGoogleWalletJobs(qaConfig, provider, 1, id);
        const assertBalance = async (balance: number) => {
          expect((await issuanceRows(t.id))[0]).toMatchObject({
            status: "SYNCED",
            last_balance: balance,
          });
          expect(sim.objects.get(objectId)).toMatchObject({
            state: "ACTIVE",
            loyaltyPoints: { balance: { int: balance } },
          });
          expect(sim.objects.get(otherObjectId)).toMatchObject({
            state: "ACTIVE",
            loyaltyPoints: { balance: { int: 0 } },
          });
        };
        await sync();
        await processGoogleWalletJobs(qaConfig, provider, 1, otherId);
        await assertBalance(0);
        const award = {
          ...p,
          actorUserId: owner.id,
          requestId: randomUUID(),
          points: 50,
          reason: "QA bonus",
        };
        await awardLoyaltyPoints(award);
        await awardLoyaltyPoints(award);
        expect((await issuanceRows(t.id))[0].status).toBe("PENDING");
        expect((await issuanceRows(other.id))[0].status).toBe("SYNCED");
        await sync();
        await assertBalance(50);
        const [reward] = await db
          .insert(loyaltyRewards)
          .values({
            tenantId: t.id,
            name: "QA reward",
            pointsRequired: 20,
            discountPercent: 10,
          })
          .returning();
        const debit = { ...p, actorUserId: owner.id, requestId: randomUUID(), rewardId: reward.id };
        await redeemLoyaltyReward(debit);
        await redeemLoyaltyReward(debit);
        await sync();
        await assertBalance(30);
        await db.execute(sql`INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason)
          VALUES(${p.tenantId}::uuid,${p.clientId}::uuid,'REVERSAL',-7,'fixture reversal')`);
        await sync();
        await assertBalance(23);
        await db
          .update(loyaltyPrograms)
          .set({ expiryDays: 1 })
          .where(eq(loyaltyPrograms.tenantId, t.id));
        await awardLoyaltyPoints({ ...award, requestId: randomUUID(), points: 9 });
        // Move only the synthetic lot's deadline into the near future.
        await db.execute(sql`UPDATE public.loyalty_point_lots SET expires_at=now()+interval '3 seconds'
          WHERE tenant_id=${t.id}::uuid AND client_id=${p.clientId}::uuid`);
        await sync();
        await assertBalance(32);
        const scheduled = await db.execute(sql`SELECT j.next_attempt_at<=l.expires_at AS timely
          FROM public.loyalty_google_sync j JOIN public.loyalty_point_lots l USING(tenant_id,client_id)
          WHERE j.id=${id}::uuid`);
        expect(scheduled.rows[0].timely).toBe(true);
        // Let the persisted clock deadline pass without an EXPIRE ledger event or
        // manually forcing the job due. PostgreSQL, not the application clock, decides.
        await db.execute(sql`SELECT pg_sleep(GREATEST(0,extract(epoch FROM
            (expires_at-clock_timestamp())))+0.05)
          FROM public.loyalty_point_lots WHERE tenant_id=${t.id}::uuid AND client_id=${p.clientId}::uuid`);
        await sync();
        await assertBalance(23);
        const beforeExpiry =
          await db.execute(sql`SELECT count(*)::int AS n FROM public.loyalty_transactions
          WHERE tenant_id=${t.id}::uuid AND client_id=${p.clientId}::uuid AND type='EXPIRE'`);
        expect(beforeExpiry.rows[0].n).toBe(0);
        await db.transaction((tx) => expireBalance(tx, t.id, p.clientId));
        await db.transaction((tx) => expireBalance(tx, t.id, p.clientId));
        await sync();
        await assertBalance(23);
        expect(sim.objects.size).toBe(2);
        expect(sim.calls.filter((c) => c.url === apiUrl && c.method === "POST")).toHaveLength(2);
      });
    });
  });
});

it("F05.01.04 requeues plan, subscription and program changes and clears remote balance while ineligible", async () => {
  await withGoogleFixture(async ({ t, s, p, owner }) => {
    const [allowed] = await db
      .insert(saasPlans)
      .values({
        code: "qa-" + randomUUID(),
        name: "QA allow",
        featureFlagsJson: { loyalty_wallet: true },
      })
      .returning();
    const [denied] = await db
      .insert(saasPlans)
      .values({
        code: "qa-" + randomUUID(),
        name: "QA deny",
        featureFlagsJson: { loyalty_wallet: false },
      })
      .returning();
    try {
      await withIssuanceTransport(async (sim) => {
        const provider = new GoogleWalletProvider(qaConfig);
        const id = await registerGoogleCard(s, p, qaConfig);
        const objectId = qaConfig.issuer + ".bt_" + id;
        const sync = () => processGoogleWalletJobs(qaConfig, provider, 1, id);
        const check = async (state: string, balance: number) => {
          expect((await issuanceRows(t.id))[0]).toMatchObject({
            status: "SYNCED",
            last_state: state,
            last_balance: balance,
          });
          expect(sim.objects.get(objectId)).toMatchObject({
            state,
            loyaltyPoints: { balance: { int: balance } },
            barcode: {
              value:
                state === "INACTIVE" ? "INACTIVE" : expect.stringMatching(/^BARBERTHEUS-CARD:/),
            },
          });
        };
        await awardLoyaltyPoints({ ...p, actorUserId: owner.id, points: 30, reason: "QA" });
        await sync();
        await check("ACTIVE", 30);
        await db.update(tenants).set({ planId: denied.id }).where(eq(tenants.id, t.id));
        expect((await issuanceRows(t.id))[0].status).toBe("PENDING");
        await sync();
        await check("INACTIVE", 0);
        await db.update(tenants).set({ planId: allowed.id }).where(eq(tenants.id, t.id));
        await sync();
        await check("ACTIVE", 30);
        const [sub] = await db
          .insert(saasSubscriptions)
          .values({
            tenantId: t.id,
            planId: allowed.id,
            status: "ACTIVE",
            currentPeriodEnd: new Date(Date.now() + 120000),
          })
          .returning();
        await sync();
        const [row] = await issuanceRows(t.id);
        expect(new Date(String(row.next_attempt_at)).getTime()).toBeLessThanOrEqual(
          sub.currentPeriodEnd.getTime(),
        );
        await db
          .update(saasSubscriptions)
          .set({ currentPeriodEnd: new Date(Date.now() - 1000) })
          .where(eq(saasSubscriptions.id, sub.id));
        await sync();
        await check("INACTIVE", 0);
        await db
          .update(saasSubscriptions)
          .set({ currentPeriodEnd: new Date(Date.now() + 86400000) })
          .where(eq(saasSubscriptions.id, sub.id));
        await sync();
        await check("ACTIVE", 30);
        await db
          .update(loyaltyPrograms)
          .set({ isActive: false })
          .where(eq(loyaltyPrograms.tenantId, t.id));
        await sync();
        await check("INACTIVE", 0);
        await db
          .update(loyaltyPrograms)
          .set({ isActive: true })
          .where(eq(loyaltyPrograms.tenantId, t.id));
        await sync();
        await check("ACTIVE", 30);
        const [before] = await issuanceRows(t.id);
        await db
          .update(saasPlans)
          .set({ featureFlagsJson: { loyalty_wallet: true, loyalty_analytics: false } })
          .where(eq(saasPlans.id, allowed.id));
        expect((await issuanceRows(t.id))[0].desired_version).toBe(before.desired_version);
        await db
          .update(saasPlans)
          .set({ featureFlagsJson: { loyalty_wallet: false } })
          .where(eq(saasPlans.id, allowed.id));
        await sync();
        await check("INACTIVE", 0);
        await db
          .update(saasPlans)
          .set({ featureFlagsJson: { loyalty_wallet: true } })
          .where(eq(saasPlans.id, allowed.id));
        await sync();
        await check("ACTIVE", 30);
        await db.update(tenants).set({ status: "SUSPENDED" }).where(eq(tenants.id, t.id));
        await sync();
        await check("INACTIVE", 0);
        await db.update(tenants).set({ status: "ACTIVE" }).where(eq(tenants.id, t.id));
        await sync();
        await check("ACTIVE", 30);
        expect(sim.objects.size).toBe(1);
        expect(sim.calls.filter((c) => c.url === apiUrl && c.method === "POST")).toHaveLength(1);
      });
    } finally {
      await db.delete(saasSubscriptions).where(eq(saasSubscriptions.tenantId, t.id));
      await db.update(tenants).set({ planId: null }).where(eq(tenants.id, t.id));
      await db.delete(saasPlans).where(eq(saasPlans.id, allowed.id));
      await db.delete(saasPlans).where(eq(saasPlans.id, denied.id));
    }
  });
});

it("F05.01.04 preserves the sync obligation when eligibility changes during a remote write", async () => {
  await withGoogleFixture(async ({ t, s, p, owner }) => {
    await withIssuanceTransport(async (sim) => {
      const provider = new GoogleWalletProvider(qaConfig);
      const id = await registerGoogleCard(s, p, qaConfig);
      const objectId = qaConfig.issuer + ".bt_" + id;
      await awardLoyaltyPoints({
        ...p,
        actorUserId: owner.id,
        points: 12,
        reason: "QA concurrent",
      });
      sim.afterCreate = async () => {
        // User deactivation changes the verified-member view during a remote write.
        // F05.01.05 additionally detaches the object in the identity transaction.
        await db.update(users).set({ isActive: false }).where(eq(users.id, s.sub));
      };
      await processGoogleWalletJobs(qaConfig, provider, 1, id);
      const [pending] = await issuanceRows(t.id);
      expect(pending).toMatchObject({ status: "PENDING", last_state: "ACTIVE" });
      expect(BigInt(String(pending.desired_version))).toBeGreaterThan(
        BigInt(String(pending.synced_version)),
      );
      expect(sim.objects.get(objectId)).toMatchObject({ state: "ACTIVE" });
      sim.afterCreate = undefined;
      await processGoogleWalletJobs(qaConfig, provider, 1, id);
      const [done] = await issuanceRows(t.id);
      expect(done).toMatchObject({ status: "SYNCED", last_state: "INACTIVE", last_balance: 0 });
      expect(done.desired_version).toBe(done.synced_version);
      expect(sim.objects.get(objectId)).toMatchObject({
        state: "INACTIVE",
        barcode: { value: "INACTIVE" },
        loyaltyPoints: { balance: { int: 0 } },
      });
      expect(sim.objects.size).toBe(1);
    });
  });
});

it("F05.01.04 preserves server-only queue permissions and dirty-trigger rollback", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    const id = await registerGoogleCard(s, p, qaConfig);
    const [before] = await issuanceRows(t.id);
    await expect(
      db.transaction(async (tx) => {
        await tx.update(tenants).set({ status: "SUSPENDED" }).where(eq(tenants.id, t.id));
        const r = await tx.execute(
          sql`SELECT desired_version FROM public.loyalty_google_sync WHERE id=${id}::uuid`,
        );
        expect(BigInt(String(r.rows[0].desired_version))).toBeGreaterThan(
          BigInt(String(before.desired_version)),
        );
        throw new Error("fixture rollback");
      }),
    ).rejects.toThrow("fixture rollback");
    expect((await issuanceRows(t.id))[0].desired_version).toBe(before.desired_version);
    const acl = await db.execute(sql`SELECT
      has_table_privilege('anon','public.loyalty_google_sync','SELECT') AS anon_queue,
      has_table_privilege('authenticated','public.loyalty_google_sync','UPDATE') AS auth_queue,
      has_function_privilege('anon','public.loyalty_google_requeue_tenant(uuid)','EXECUTE') AS anon_trigger,
      has_function_privilege('authenticated','public.loyalty_google_requeue_tenant(uuid)','EXECUTE') AS auth_trigger`);
    expect(acl.rows[0]).toEqual({
      anon_queue: false,
      auth_queue: false,
      anon_trigger: false,
      auth_trigger: false,
    });
  });
});

it.each(["user", "email-proof", "history-claim", "client-link"] as const)(
  "F05.01.05 permanently detaches the old Google object on %s identity loss and never reactivates it",
  async (cause) => {
    await withGoogleFixture(async ({ t, s, p, owner }) => {
      await withGoogleFixture(async ({ t: other, s: otherS, p: otherP }) => {
        await withIssuanceTransport(async (sim) => {
          const provider = new GoogleWalletProvider(qaConfig);
          const oldId = await registerGoogleCard(s, p, qaConfig);
          const foreignId = await registerGoogleCard(otherS, otherP, qaConfig);
          const remote = (id: string) => qaConfig.issuer + ".bt_" + id;
          await awardLoyaltyPoints({
            ...p,
            actorUserId: owner.id,
            points: 40,
            reason: "QA identity",
          });
          await processGoogleWalletJobs(qaConfig, provider, 1, oldId);
          await processGoogleWalletJobs(qaConfig, provider, 1, foreignId);
          const [before] = await issuanceRows(t.id);
          const [foreignBefore] = await issuanceRows(other.id);
          const change = async (restore: boolean) => {
            if (cause === "user")
              await db.update(users).set({ isActive: restore }).where(eq(users.id, s.sub));
            if (cause === "email-proof")
              await db
                .update(clientEmailVerifications)
                .set({ verifiedAt: restore ? new Date() : null })
                .where(eq(clientEmailVerifications.userId, s.sub));
            if (cause === "history-claim")
              await db
                .update(clientHistoryClaims)
                .set({ status: restore ? "APPROVED" : "REJECTED" })
                .where(eq(clientHistoryClaims.userId, s.sub));
            if (cause === "client-link")
              await db
                .update(clients)
                .set({ userId: restore ? s.sub : null })
                .where(eq(clients.id, p.clientId));
          };
          await change(false);
          const [revoked] = await issuanceRows(t.id);
          expect(revoked).toMatchObject({ id: oldId, card_id: null, status: "PENDING" });
          expect(BigInt(String(revoked.desired_version))).toBeGreaterThan(
            BigInt(String(before.desired_version)),
          );
          expect((await issuanceRows(other.id))[0]).toEqual(foreignBefore);
          await expect(registerGoogleCard(s, p, qaConfig)).rejects.toThrow();
          // Even restoration before the worker runs must not resurrect the old object.
          await change(true);
          const newId = await registerGoogleCard(s, p, qaConfig);
          expect(newId).not.toBe(oldId);
          await processGoogleWalletJobs(qaConfig, provider, 1, oldId);
          await processGoogleWalletJobs(qaConfig, provider, 1, newId);
          expect(sim.objects.get(remote(oldId))).toMatchObject({
            state: "INACTIVE",
            barcode: { value: "INACTIVE" },
            loyaltyPoints: { balance: { int: 0 } },
          });
          expect(sim.objects.get(remote(newId))).toMatchObject({
            state: "ACTIVE",
            loyaltyPoints: { balance: { int: 40 } },
          });
          expect(sim.objects.get(remote(foreignId))).toMatchObject({
            state: "ACTIVE",
            loyaltyPoints: { balance: { int: 0 } },
          });
          const rows = await issuanceRows(t.id);
          expect(rows.find((r) => r.id === oldId)).toMatchObject({
            card_id: null,
            status: "SYNCED",
            last_state: "INACTIVE",
            last_balance: 0,
          });
          expect(rows.find((r) => r.id === newId)).toMatchObject({
            card_id: before.card_id,
            status: "SYNCED",
            last_state: "ACTIVE",
            last_balance: 40,
          });
        });
      });
    });
  },
);

it("F05.01.05 self-revocation is authenticated, scoped, idempotent and durable with Wallet disabled", async () => {
  await withGoogleFixture(async ({ t, s, p, owner }) => {
    await withGoogleFixture(async ({ t: other, s: otherS, p: otherP }) => {
      await withIssuanceTransport(async (sim) => {
        const provider = new GoogleWalletProvider(qaConfig);
        const id = await registerGoogleCard(s, p, qaConfig);
        const foreign = await registerGoogleCard(otherS, otherP, qaConfig);
        await processGoogleWalletJobs(qaConfig, provider, 1, id);
        await processGoogleWalletJobs(qaConfig, provider, 1, foreign);
        const req = (scope: object, origin = "https://example.invalid") =>
          new Request("https://example.invalid/api/client/loyalty/wallet", {
            method: "DELETE",
            headers: { origin, "Content-Type": "application/json" },
            body: JSON.stringify({ ...scope, provider: "google" }),
          });
        expect((await revokeWallet(req(p))).status).toBe(401);
        cookie.value = await signRecordedSession({
          sub: owner.id,
          email: owner.email,
          fullName: owner.fullName,
          role: owner.role,
          tenantId: t.id,
          twoFactorVerified: true,
        });
        expect((await revokeWallet(req(p))).status).toBe(403);
        cookie.value = await signRecordedSession(s);
        expect((await revokeWallet(req(p, "https://foreign.invalid"))).status).toBe(403);
        expect((await revokeWallet(req({ ...p, clientId: "invalid" }))).status).toBe(400);
        const foreignBefore = (await issuanceRows(other.id))[0];
        const count = sim.calls.length;
        vi.stubEnv("LOYALTY_WALLET_ENABLED", "false");
        vi.stubEnv("GOOGLE_WALLET_SYNC_MODE", "disabled");
        const miss = await revokeWallet(req(otherP));
        expect(await miss.json()).toEqual({ ok: true });
        expect((await issuanceRows(other.id))[0]).toEqual(foreignBefore);
        const response = await revokeWallet(req(p));
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.json()).toEqual({ ok: true });
        const [row] = await issuanceRows(t.id);
        expect(row).toMatchObject({
          card_id: null,
          status: "PENDING",
          revocation_reason: "CLIENT_REQUEST",
        });
        expect(row.revoked_at).toBeTruthy();
        expect(await (await revokeWallet(req(p))).json()).toEqual({ ok: true });
        expect((await issuanceRows(t.id))[0]).toEqual(row);
        expect(sim.calls).toHaveLength(count);
        // A due revocation outranks an even older regular due refresh.
        await db.execute(
          sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now()-interval '1 day' WHERE id=${foreign}::uuid`,
        );
        const recovery = new GoogleWalletProvider(qaConfig);
        sim.oauthStatus = 429;
        await expect(processGoogleWalletJobs(qaConfig, recovery, 1)).resolves.toMatchObject({
          retried: 1,
        });
        expect((await issuanceRows(t.id))[0]).toMatchObject({
          card_id: null,
          status: "PENDING",
          last_error: "HTTP_429",
        });
        expect((await issuanceRows(other.id))[0].last_error).toBeNull();
        sim.oauthStatus = undefined;
        await db.execute(
          sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now() WHERE id=${id}::uuid`,
        );
        await processGoogleWalletJobs(qaConfig, recovery, 1);
        expect((await issuanceRows(t.id))[0]).toMatchObject({
          status: "SYNCED",
          last_state: "INACTIVE",
          last_balance: 0,
        });
        expect(sim.objects.get(qaConfig.issuer + ".bt_" + id)).toMatchObject({ state: "INACTIVE" });
      });
    });
  });
});

it("F05.01.05 preserves revocation audit metadata, rollback and irreversibility", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    const id = await registerGoogleCard(s, p, qaConfig);
    const [before] = await issuanceRows(t.id);
    await db.update(users).set({ fullName: "QA new display name" }).where(eq(users.id, s.sub));
    expect((await issuanceRows(t.id))[0]).toEqual(before);
    await expect(
      db.transaction(async (tx) => {
        await tx.update(users).set({ isActive: false }).where(eq(users.id, s.sub));
        const r = await tx.execute(
          sql`SELECT card_id,revocation_reason FROM public.loyalty_google_sync WHERE id=${id}::uuid`,
        );
        expect(r.rows[0]).toEqual({ card_id: null, revocation_reason: "USER_IDENTITY_CHANGED" });
        throw Error("rollback QA");
      }),
    ).rejects.toThrow("rollback QA");
    expect((await issuanceRows(t.id))[0]).toEqual(before);
    await db.delete(clientEmailVerifications).where(eq(clientEmailVerifications.userId, s.sub));
    const [revoked] = await issuanceRows(t.id);
    expect(revoked).toMatchObject({
      card_id: null,
      revocation_reason: "EMAIL_VERIFICATION_REVOKED",
    });
    await expect(
      db.execute(
        sql`UPDATE public.loyalty_google_sync SET card_id=${before.card_id}::uuid WHERE id=${id}::uuid`,
      ),
    ).rejects.toThrow();
    await expect(
      db.execute(
        sql`UPDATE public.loyalty_google_sync SET revoked_at=NULL,revocation_reason=NULL WHERE id=${id}::uuid`,
      ),
    ).rejects.toThrow();
    expect((await issuanceRows(t.id))[0]).toEqual(revoked);
    const acl = await db.execute(sql`SELECT
      has_function_privilege('anon','public.loyalty_google_revoke_identity(uuid,uuid,uuid,text)','EXECUTE') AS anon_revoke,
      has_function_privilege('authenticated','public.loyalty_google_revoke_identity(uuid,uuid,uuid,text)','EXECUTE') AS auth_revoke`);
    expect(acl.rows[0]).toEqual({ anon_revoke: false, auth_revoke: false });
  });
});

it("F05.01.05 serializes registration against a committing identity revocation", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    let pending: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(41035,hashtext(${s.sub}::uuid::text))`);
      pending = registerGoogleCard(s, p, qaConfig).then(
        () => null,
        (e) => e,
      );
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const r = await tx.execute(
          sql`SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND classid=41035 AND NOT granted) AS waiting`,
        );
        if (r.rows[0].waiting) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(waiting).toBe(true);
      await tx.update(users).set({ isActive: false }).where(eq(users.id, s.sub));
    });
    expect(await pending).toBeInstanceOf(Error);
    expect(await issuanceRows(t.id)).toEqual([]);
    await db.update(users).set({ isActive: true }).where(eq(users.id, s.sub));
    expect(await registerGoogleCard(s, p, qaConfig)).toBeTruthy();
  });
});

it("F05.01.06 bounds repeated lost database confirmations and preserves the revocation obligation", async () => {
  await withGoogleFixture(async ({ s, p }) => {
    const id = await registerGoogleCard(s, p, config);
    const provider = {
      sync: vi.fn<(id: string, state: WalletState) => Promise<void>>().mockResolvedValue(undefined),
    };
    await processGoogleWalletJobs(config, provider, 1, id);
    await db.execute(
      sql`SELECT public.loyalty_google_revoke_identity(${s.sub}::uuid,${p.tenantId}::uuid,${p.clientId}::uuid,'CLIENT_REQUEST')`,
    );
    const row = async () =>
      (await db.execute(sql`SELECT * FROM public.loyalty_google_sync WHERE id=${id}::uuid`))
        .rows[0];
    const transaction = db.transaction.bind(db);
    for (let attempt = 1; attempt <= 8; attempt++) {
      await db.execute(
        sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now() WHERE id=${id}::uuid`,
      );
      const spy = vi.spyOn(db, "transaction").mockImplementationOnce((fn, options) =>
        transaction(async (tx) => {
          await fn(tx);
          throw new Error("synthetic lost confirmation");
        }, options),
      );
      try {
        const result = await processGoogleWalletJobs(config, provider, 1, id);
        expect(result).toMatchObject(attempt < 8 ? { retried: 1 } : { failed: 1 });
      } finally {
        spy.mockRestore();
      }
      expect(await row()).toMatchObject({
        card_id: null,
        attempts: attempt,
        status: attempt < 8 ? "PENDING" : "FAILED",
        last_error: "REMOTE_WRITE_UNCERTAIN",
        last_state: "ACTIVE",
      });
      expect(new Date(String((await row()).next_attempt_at)).getTime()).toBeGreaterThan(Date.now());
    }
    await db.execute(
      sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now() WHERE id=${id}::uuid`,
    );
    expect(await processGoogleWalletJobs(config, provider, 1, id)).toEqual({
      synced: 0,
      failed: 0,
      retried: 0,
    });
    expect(provider.sync).toHaveBeenCalledTimes(9);
    const report = await readContinuity(pool);
    expect(report.evidence?.googleWallet).toMatchObject({
      failed: 1,
      revocationsPending: 1,
      revocationsFailed: 1,
      providerAvailability: "UNKNOWN",
    });
    expect(report.signals).toContainEqual({
      code: "GOOGLE_WALLET_REVOCATION_FAILED",
      severity: "CRITICAL",
      count: 1,
    });
    expect(JSON.stringify(report)).not.toContain(id);
    expect(JSON.stringify(report)).not.toContain(s.email);
    expect(JSON.stringify(report)).not.toContain("REMOTE_WRITE_UNCERTAIN");
    // Authorized operator recovery in a disposable database. Optimistic guard
    // prevents resetting a newer obligation, and never restores card linkage.
    const failed = await row();
    const requeue = (version: string) =>
      db.execute(sql`UPDATE public.loyalty_google_sync
      SET status='PENDING',attempts=0,next_attempt_at=now()
      WHERE id=${id}::uuid AND status='FAILED' AND lease_token IS NULL
        AND desired_version=${version}::bigint AND last_error='REMOTE_WRITE_UNCERTAIN'
      RETURNING id`);
    expect((await requeue(String(BigInt(String(failed.desired_version)) - 1n))).rows).toHaveLength(
      0,
    );
    expect((await requeue(String(failed.desired_version))).rows).toHaveLength(1);
    expect((await requeue(String(failed.desired_version))).rows).toHaveLength(0);
    expect(await processGoogleWalletJobs(config, provider, 1, id)).toMatchObject({ synced: 1 });
    expect(provider.sync.mock.lastCall?.[1]).toMatchObject({
      state: "INACTIVE",
      balance: 0,
      cardId: null,
    });
    expect(await row()).toMatchObject({
      status: "SYNCED",
      card_id: null,
      last_state: "INACTIVE",
      revocation_reason: "CLIENT_REQUEST",
    });
    expect((await readContinuity(pool)).evidence?.googleWallet).toMatchObject({
      failed: 0,
      revocationsPending: 0,
      revocationsFailed: 0,
    });
  });
});

it("F05.01.06 shares a deadline across OAuth, PATCH and reconciliation", async () => {
  const deadline = new AbortController();
  const native = AbortSignal.timeout.bind(AbortSignal);
  const spy = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) => (ms === 12_000 ? deadline.signal : native(ms)));
  const mock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "fake", expires_in: 3600 }))
    .mockImplementationOnce(async () => {
      deadline.abort();
      return new Response(null, { status: 404 });
    });
  try {
    await expect(
      new GoogleWalletProvider(config, mock).sync("123456.bt_test", state),
    ).rejects.toMatchObject({ code: "NETWORK", retryable: true });
    expect(mock).toHaveBeenCalledTimes(2);
    expect(mock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(mock.mock.calls[1][1]?.signal?.aborted).toBe(true);
  } finally {
    spy.mockRestore();
  }
});

it("F05.01.06 records retrying cron as DEGRADED and subsequent recovery as SUCCEEDED", async () => {
  await withGoogleFixture(async ({ s, p }) => {
    const id = await registerGoogleCard(s, p, qaConfig);
    const start = new Date();
    const request = (authorized: boolean) =>
      new Request("https://example.invalid/api/cron/google-wallet", {
        headers: authorized ? { authorization: "Bearer fixture-wallet-cron" } : {},
      });
    try {
      await withIssuanceTransport(async (sim) => {
        vi.stubEnv("CRON_SECRET", "fixture-wallet-cron");
        vi.stubEnv("LOYALTY_SCHEDULES_ENABLED", "false");
        expect((await walletCron(request(false))).status).toBe(401);
        expect(await (await walletCron(request(true))).json()).toMatchObject({
          skipped: "loyalty_schedules_disabled",
        });
        expect(sim.calls).toHaveLength(0);
        vi.stubEnv("LOYALTY_SCHEDULES_ENABLED", "true");
        sim.oauthStatus = 429;
        expect(await (await walletCron(request(true))).json()).toMatchObject({
          result: { retried: 1, degraded: true },
        });
        const latest = async () =>
          (
            await db.execute(
              sql`SELECT status,error_code FROM public.cron_job_runs WHERE job_key='google-wallet' AND started_at>=${start.toISOString()}::timestamptz ORDER BY started_at DESC LIMIT 1`,
            )
          ).rows[0];
        expect(await latest()).toEqual({ status: "DEGRADED", error_code: "PARTIAL_FAILURE" });
        await db.execute(
          sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now() WHERE id=${id}::uuid`,
        );
        const callsBeforeRecovery = sim.calls.length;
        expect(await (await walletCron(request(true))).json()).toMatchObject({
          result: { deferred: "CIRCUIT_OPEN", retried: 0, degraded: true },
        });
        expect(sim.calls).toHaveLength(callsBeforeRecovery);
        await db.execute(
          sql`UPDATE public.loyalty_google_issuer_guard SET open_until=now()-interval '1 second' WHERE issuer_key=${walletIssuerKey(qaConfig.issuer)}`,
        );
        sim.oauthStatus = undefined;
        expect(await (await walletCron(request(true))).json()).toMatchObject({
          result: { synced: 1, degraded: false },
        });
        expect(await latest()).toEqual({ status: "SUCCEEDED", error_code: null });
      });
    } finally {
      await db.execute(
        sql`DELETE FROM public.cron_job_runs WHERE job_key='google-wallet' AND started_at>=${start.toISOString()}::timestamptz`,
      );
    }
  });
});

it("F05.01.08 prioritizes revocation, aged work and current entitlement over routine reconciliation", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    const c = { ...config, classId: config.issuer + ".capacity" };
    const active = await registerGoogleCard(s, p, c);
    const insert = async (
      status: string,
      lastState: string,
      age: string,
      synced: number,
      classId = c.classId,
    ) => {
      const r = await db.execute(sql`INSERT INTO public.loyalty_google_sync
        (tenant_id,client_id,user_id,issuer_id,class_id,status,last_state,desired_version,synced_version,next_attempt_at)
        VALUES (${t.id}::uuid,${p.clientId}::uuid,${s.sub}::uuid,${c.issuer},${classId},${status},${lastState},2,${synced},now()-${age}::interval)
        RETURNING id`);
      return String(r.rows[0].id);
    };
    const routine = await insert("SYNCED", "INACTIVE", "2 hours", 2);
    const aged = await insert("SYNCED", "INACTIVE", "25 hours", 2);
    const revoke = await insert("PENDING", "ACTIVE", "1 second", 1);
    const future = await insert("SYNCED", "INACTIVE", "-1 day", 2);
    const failed = await insert("FAILED", "ACTIVE", "2 days", 1);
    const foreign = await insert("PENDING", "ACTIVE", "2 days", 1, config.classId);
    const provider = {
      sync: vi.fn<(id: string, state: WalletState) => Promise<void>>().mockResolvedValue(undefined),
    };
    expect(await processGoogleWalletJobs(c, provider, 99)).toEqual({
      synced: 3,
      failed: 0,
      retried: 0,
    });
    const ids = () => provider.sync.mock.calls.map(([id]) => id.replace(c.issuer + ".bt_", ""));
    expect(ids()).toEqual([revoke, aged, active]);
    expect(provider.sync.mock.calls[0][1]).toMatchObject({ state: "INACTIVE", balance: 0 });
    expect(await processGoogleWalletJobs(c, provider, 99)).toMatchObject({ synced: 1 });
    expect(ids()).toEqual([revoke, aged, active, routine]);
    expect(ids()).not.toContain(future);
    expect(ids()).not.toContain(failed);
    expect(ids()).not.toContain(foreign);
  });
});

it("F05.01.08 stops a batch on rate limiting without spending untouched jobs' retry budgets", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    const c = { ...config, classId: config.issuer + ".capacity" };
    await db.execute(sql`INSERT INTO public.loyalty_google_sync
      (tenant_id,client_id,user_id,issuer_id,class_id,last_state,next_attempt_at)
      SELECT ${t.id}::uuid,${p.clientId}::uuid,${s.sub}::uuid,${c.issuer},${c.classId},'ACTIVE',now()-i*interval '1 second'
      FROM generate_series(1,3) i`);
    const provider = new GoogleWalletProvider(
      c,
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 429 })),
    );
    const sync = vi.spyOn(provider, "sync");
    expect(await processGoogleWalletJobs(c, provider, 3)).toEqual({
      synced: 0,
      failed: 0,
      retried: 1,
    });
    expect(sync).toHaveBeenCalledTimes(1);
    const rows = await issuanceRows(t.id);
    expect(rows.filter((row) => row.last_error === "HTTP_429")).toHaveLength(1);
    expect(rows.filter((row) => row.attempts === 0 && row.status === "PENDING")).toHaveLength(2);
    const recovery = {
      sync: vi.fn<(id: string, state: WalletState) => Promise<void>>().mockResolvedValue(undefined),
    };
    expect(await processGoogleWalletJobs(c, recovery, 3)).toEqual({
      synced: 2,
      failed: 0,
      retried: 0,
    });
    expect(recovery.sync).toHaveBeenCalledTimes(2);
    expect((await issuanceRows(t.id)).filter((row) => row.last_error === "HTTP_429")).toHaveLength(
      1,
    );
  });
});

it("F05.01.08 drains 150 due obligations under concurrent bounded batches without touching 850 future rows", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    const c = { ...config, classId: config.issuer + ".load" };
    await db.execute(sql`INSERT INTO public.loyalty_google_sync
      (tenant_id,client_id,user_id,issuer_id,class_id,status,last_state,desired_version,synced_version,next_attempt_at)
      SELECT ${t.id}::uuid,${p.clientId}::uuid,${s.sub}::uuid,${c.issuer},${c.classId},
        CASE WHEN i<=150 THEN 'PENDING' ELSE 'SYNCED' END,
        CASE WHEN i<=150 THEN 'ACTIVE' ELSE 'INACTIVE' END,2,
        CASE WHEN i<=150 THEN 1 ELSE 2 END,
        CASE WHEN i<=150 THEN now()-interval '1 hour' ELSE now()+interval '1 day' END
      FROM generate_series(1,1000) i`);
    const provider = {
      sync: vi.fn<(id: string, state: WalletState) => Promise<void>>().mockResolvedValue(undefined),
    };
    const timings: number[] = [];
    const started = performance.now();
    for (let round = 0; round < 25; round++) {
      const results = await Promise.all(
        Array.from({ length: 2 }, async () => {
          const start = performance.now();
          const result = await processGoogleWalletJobs(c, provider, 99);
          timings.push(performance.now() - start);
          return result;
        }),
      );
      expect(results).toEqual(
        Array.from({ length: 2 }, () => ({ synced: 3, failed: 0, retried: 0 })),
      );
    }
    const elapsedMs = performance.now() - started;
    expect(provider.sync).toHaveBeenCalledTimes(150);
    expect(new Set(provider.sync.mock.calls.map(([id]) => id)).size).toBe(150);
    expect(
      provider.sync.mock.calls.every(
        ([, state]) => state.state === "INACTIVE" && state.balance === 0,
      ),
    ).toBe(true);
    const rows = await issuanceRows(t.id);
    expect(rows).toHaveLength(1000);
    expect(
      rows.filter(
        (row) =>
          row.status === "SYNCED" &&
          row.last_state === "INACTIVE" &&
          row.synced_version === row.desired_version,
      ),
    ).toHaveLength(1000);
    expect(rows.filter((row) => row.last_synced_at !== null)).toHaveLength(150);
    expect(await processGoogleWalletJobs(c, provider, 3)).toEqual({
      synced: 0,
      failed: 0,
      retried: 0,
    });
    const sorted = timings.sort((a, b) => a - b);
    const percentile = (q: number) => Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(2));
    console.info(
      "[wallet-capacity-local]",
      JSON.stringify({
        rows: 1000,
        processed: 150,
        workers: 2,
        batches: 50,
        elapsedMs: Number(elapsedMs.toFixed(2)),
        p50Ms: percentile(0.5),
        p95Ms: percentile(0.95),
        p99Ms: percentile(0.99),
        providerContacted: false,
      }),
    );
  });
});

function walletQuotaKey(userId: string) {
  return (
    "wallet-issue:v1:" + createHmac("sha256", getJwtSecretString()).update(userId).digest("hex")
  );
}

it("F05.01.09 rejects oversized Wallet mutation bodies, including streaming bodies, before provider contact", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    await withIssuanceTransport(async (sim) => {
      cookie.value = await signRecordedSession(s);
      const body = JSON.stringify({ ...p, provider: "google", ignored: "x".repeat(4096) });
      const headers = { origin: "https://example.invalid", "content-type": "application/json" };
      for (const [method, handler] of [
        ["POST", issueWallet],
        ["DELETE", revokeWallet],
      ] as const) {
        const url = "https://example.invalid/api/client/loyalty/wallet";
        const large = await handler(
          new Request(url, {
            method,
            headers: { ...headers, "content-length": String(body.length) },
            body,
          }),
        );
        expect(large.status).toBe(413);
        expect(large.headers.get("cache-control")).toBe("no-store");
        const bytes = new TextEncoder().encode(body);
        const streaming = new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.slice(0, 2000));
            controller.enqueue(bytes.slice(2000));
            controller.close();
          },
        });
        const request = new Request(url, {
          method,
          headers,
          body: streaming,
          duplex: "half",
        } as RequestInit);
        expect((await handler(request)).status).toBe(413);
        expect((await handler(new Request(url, { method, headers, body: "{" }))).status).toBe(400);
      }
      expect(sim.calls).toHaveLength(0);
      expect(await issuanceRows(t.id)).toEqual([]);
    });
  });
});

it("F05.01.09 durably limits concurrent Google issuance per authenticated user without blocking revocation or another account", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    await withGoogleFixture(async ({ t: other, s: otherSession, p: otherScope }) => {
      await withIssuanceTransport(async (sim) => {
        cookie.value = await signRecordedSession(s);
        expect(await referenceFrom(await issueWallet(walletRequest(p)))).toBeTruthy();
        const initialCalls = sim.calls.length;
        const responses = await Promise.all(
          Array.from({ length: 12 }, () => issueWallet(walletRequest(p))),
        );
        expect(responses.filter((r) => r.status === 429)).toHaveLength(1);
        expect(responses.filter((r) => r.status === 200)).toHaveLength(11);
        expect(sim.calls).toHaveLength(initialCalls);
        const limited = await issueWallet(walletRequest(p));
        expect(limited.status).toBe(429);
        expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
        expect(limited.headers.get("cache-control")).toBe("no-store");
        expect(await limited.json()).not.toHaveProperty("url");
        const state = await db.execute(
          sql`SELECT failed_count,locked_until FROM public.auth_login_attempts WHERE identifier=${walletQuotaKey(s.sub)}`,
        );
        expect(state.rows[0]).toMatchObject({ failed_count: 14 });
        expect(state.rows[0].locked_until).not.toBeNull();
        // An independent account can still issue. A request for its scope with the
        // first account's cookie cannot bypass membership, nor spend its quota.
        expect((await issueWallet(walletRequest(otherScope))).status).toBe(503);
        cookie.value = await signRecordedSession(otherSession);
        expect(await referenceFrom(await issueWallet(walletRequest(otherScope)))).toBeTruthy();
        expect(await issuanceRows(other.id)).toHaveLength(1);
        cookie.value = await signRecordedSession(s);
        const result = await revokeWallet(
          new Request("https://example.invalid/api/client/loyalty/wallet", {
            method: "DELETE",
            headers: { origin: "https://example.invalid" },
            body: JSON.stringify({ ...p, provider: "google" }),
          }),
        );
        expect(result.status).toBe(200);
        expect((await issuanceRows(t.id))[0]).toMatchObject({
          card_id: null,
          revocation_reason: "CLIENT_REQUEST",
        });
        // Simulate passage of the window in the disposable database.
        await db.execute(
          sql`UPDATE public.auth_login_attempts SET window_started_at=now()-interval '16 minutes',locked_until=now()-interval '1 minute' WHERE identifier=${walletQuotaKey(s.sub)}`,
        );
        expect(await referenceFrom(await issueWallet(walletRequest(p)))).toBeTruthy();
        expect(await issuanceRows(t.id)).toHaveLength(2);
      });
    });
  });
});

it("F05.01.10 defers actual issuance after 429, preserves retries, recovers once and allows revocation at the issuer cap", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    await withIssuanceTransport(async (sim) => {
      cookie.value = await signRecordedSession(s);
      sim.oauthStatus = 429;
      expect((await issueWallet(walletRequest(p))).status).toBe(503);
      const initial = (await issuanceRows(t.id))[0];
      expect(initial).toMatchObject({ status: "PENDING", attempts: 1, last_error: "HTTP_429" });
      const calls = sim.calls.length;
      await db.execute(
        sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now() WHERE id=${initial.id}::uuid`,
      );
      expect((await issueWallet(walletRequest(p))).status).toBe(503);
      expect((await issuanceRows(t.id))[0]).toMatchObject({
        status: "PENDING",
        attempts: 1,
        last_error: "HTTP_429",
      });
      expect(sim.calls).toHaveLength(calls);
      await db.execute(
        sql`UPDATE public.loyalty_google_issuer_guard SET open_until=now()-interval '1 second' WHERE issuer_key=${walletIssuerKey(qaConfig.issuer)}`,
      );
      sim.oauthStatus = undefined;
      expect(await referenceFrom(await issueWallet(walletRequest(p)))).toBeTruthy();
      expect((await issuanceRows(t.id))[0]).toMatchObject({ status: "SYNCED" });
      await db.execute(
        sql`UPDATE public.loyalty_google_issuer_guard SET issued=240 WHERE issuer_key=${walletIssuerKey(qaConfig.issuer)}`,
      );
      const before = sim.calls.length;
      const limited = await issueWallet(walletRequest(p));
      expect(limited.status).toBe(429);
      expect(limited.headers.get("cache-control")).toBe("no-store");
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await limited.json()).not.toHaveProperty("url");
      const revoked = await revokeWallet(
        new Request("https://example.invalid/api/client/loyalty/wallet", {
          method: "DELETE",
          headers: { origin: "https://example.invalid", "content-type": "application/json" },
          body: JSON.stringify({ ...p, provider: "google" }),
        }),
      );
      expect(revoked.status).toBe(200);
      expect((await issuanceRows(t.id))[0]).toMatchObject({
        card_id: null,
        revocation_reason: "CLIENT_REQUEST",
      });
      expect(sim.calls).toHaveLength(before);
    });
  });
});

it("F05.01.10 parses and bounds HTTP Retry-After without exposing provider content", async () => {
  for (const [header, expected] of [
    ["120", 120],
    ["999999", 3600],
    ["invalid", undefined],
  ] as const) {
    const mock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("private response", { status: 429, headers: { "retry-after": header } }),
      );
    await expect(
      new GoogleWalletProvider(config, mock).sync("123456.bt_test", state),
    ).rejects.toMatchObject({
      code: "HTTP_429",
      retryable: true,
      retryAfterSeconds: expected,
      message: "HTTP_429",
    });
    expect(mock).toHaveBeenCalledTimes(1);
  }
  const date = new Date(Date.now() + 180000).toUTCString();
  const mock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "fake", expires_in: 3600 }))
    .mockResolvedValueOnce(
      new Response("private response", { status: 429, headers: { "retry-after": date } }),
    );
  try {
    await new GoogleWalletProvider(config, mock).sync("123456.bt_test", state);
    throw new Error("Expected provider rejection");
  } catch (e) {
    expect(e).toBeInstanceOf(GoogleSyncError);
    expect((e as GoogleSyncError).retryAfterSeconds).toBeGreaterThanOrEqual(178);
    expect((e as GoogleSyncError).retryAfterSeconds).toBeLessThanOrEqual(180);
  }
});

it("F05.01.10 fences a permit expiring after admission and returns the claimed job without spending retries", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    await resetGuard();
    const id = await registerGoogleCard(s, p, config);
    const original = walletGuard.beginWalletTransport;
    const spy = vi
      .spyOn(walletGuard, "beginWalletTransport")
      .mockImplementationOnce(async (...args) => {
        const admission = await original(...args);
        if ("permit" in admission) {
          await db.execute(sql`UPDATE public.loyalty_google_transport_slots SET expires_at=now()-interval '1 second'
          WHERE token=${admission.permit.token}::uuid`);
        }
        return admission;
      });
    const provider = { sync: vi.fn(async () => {}) };
    try {
      expect(await guardedQueue(config, provider, 1, id)).toMatchObject({
        synced: 0,
        retried: 0,
        failed: 0,
        deferred: "PERMIT_LOST",
      });
      expect(provider.sync).not.toHaveBeenCalled();
      expect((await issuanceRows(t.id))[0]).toMatchObject({
        status: "PENDING",
        attempts: 0,
        lease_token: null,
        lease_until: null,
      });
      expect(await guardedQueue(config, provider, 1, id)).toMatchObject({ synced: 1 });
      expect(provider.sync).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      await resetGuard();
    }
  });
});

it("F05.01.11 returns sanitized 503 during issuer contention without creating a job or contacting Google", async () => {
  await withGoogleFixture(async ({ t, s, p }) => {
    await withIssuanceTransport(async (sim) => {
      cookie.value = await signRecordedSession(s);
      await walletGuard.reserveWalletIssuance(qaConfig.issuer, p.tenantId);
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query(
          "SELECT 1 FROM public.loyalty_google_issuer_guard WHERE issuer_key=$1 FOR UPDATE",
          [walletIssuerKey(qaConfig.issuer)],
        );
        const response = await issueWallet(walletRequest(p));
        expect(response.status).toBe(503);
        expect(response.headers.get("retry-after")).toBe("5");
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.json()).toEqual({
          error: "Servicio Wallet temporalmente ocupado; intenta más tarde",
        });
        expect(sim.calls).toHaveLength(0);
        expect(await issuanceRows(t.id)).toEqual([]);
      } finally {
        await c.query("ROLLBACK");
        c.release();
      }
      expect(await referenceFrom(await issueWallet(walletRequest(p)))).toBeTruthy();
      expect((await issuanceRows(t.id))[0]).toMatchObject({ status: "SYNCED" });
    });
  });
});

it.skipIf(process.env.WALLET_LOAD_QA !== "1")(
  "F05.01.12 drains protected backlog after simulated 429 and 503 without duplicate success or touching future work",
  async () => {
    const { localPerformanceDatabase, summarizeTimings } =
      await import("../scripts/performance-baseline-utils");
    localPerformanceDatabase(process.env.DATABASE_URL, process.env.DEMO_SEED_CONFIRM);
    await withGoogleFixture(async ({ t, s, p }) => {
      const issuer = BigInt("0x" + randomUUID().replace(/-/g, "").slice(0, 16)).toString();
      const c = { ...config, issuer, classId: issuer + ".load" };
      const key = walletIssuerKey(issuer);
      const total = 600,
        due = 120;
      const queued = await db.execute(sql`INSERT INTO public.loyalty_google_sync
      (tenant_id,client_id,user_id,issuer_id,class_id,status,last_state,desired_version,synced_version,next_attempt_at)
      SELECT ${t.id}::uuid,${p.clientId}::uuid,${s.sub}::uuid,${issuer},${c.classId},
      CASE WHEN i<=${due} THEN 'PENDING' ELSE 'SYNCED' END,
      CASE WHEN i<=${due} THEN 'ACTIVE' ELSE 'INACTIVE' END,2,
      CASE WHEN i<=${due} THEN 1 ELSE 2 END,
      CASE WHEN i<=${due} THEN now()-interval '1 hour' ELSE now()+interval '1 day' END
      FROM generate_series(1,${total}) i RETURNING id`);
      expect(queued.rowCount).toBe(total);
      let active = 0,
        peak = 0,
        calls = 0;
      let error: GoogleSyncError | undefined = new GoogleSyncError("HTTP_429", true, 120);
      const successes = new Set<string>();
      const latencies: number[] = [];
      let holdProbe: (() => Promise<void>) | undefined;
      const provider = {
        sync: async (id: string, state: WalletState) => {
          calls++;
          active++;
          peak = Math.max(peak, active);
          try {
            await holdProbe?.();
            await new Promise((resolve) => setTimeout(resolve, 20));
            if (error) throw error;
            expect(state).toMatchObject({ state: "INACTIVE", balance: 0 });
            expect(successes.has(id)).toBe(false);
            successes.add(id);
          } finally {
            active--;
          }
        },
      };
      const process = async () => {
        const start = performance.now();
        try {
          return await guardedQueue(c, provider, 3, undefined, "worker");
        } finally {
          latencies.push(performance.now() - start);
        }
      };
      const expire = async () => {
        // Advance only fixture scheduling, not the operating clock.
        await db.execute(
          sql`UPDATE public.loyalty_google_issuer_guard SET open_until=now()-interval '1 second' WHERE issuer_key=${key}`,
        );
        await db.execute(sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now()
        WHERE issuer_id=${issuer} AND class_id=${c.classId} AND status='PENDING' AND last_error IS NOT NULL`);
      };
      const openBurst = async () => {
        const before = calls;
        const res = await Promise.all(Array.from({ length: 24 }, process));
        expect(
          res.every(
            (r) =>
              (r.deferred === "CIRCUIT_OPEN" || r.deferred === "TRANSPORT_BUSY") &&
              r.synced === 0 &&
              r.retried === 0 &&
              r.failed === 0,
          ),
        ).toBe(true);
        // .13 can deny excess invocations before distributed admission. At
        // least one must observe the actual circuit; none can claim work.
        expect(res.some((r) => r.deferred === "CIRCUIT_OPEN")).toBe(true);
        expect(calls).toBe(before);
        return res.length;
      };
      const started = performance.now();
      try {
        expect(await process()).toMatchObject({ retried: 1, synced: 0 });
        const denied429 = await openBurst();
        expect((await issuanceRows(t.id)).filter((r) => r.attempts === 1)).toHaveLength(1);
        await expire();
        error = undefined;
        // The half-open proof is one call even with competing workers.
        const beforeProbe = calls;
        let entered!: () => void, release!: () => void;
        const entering = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        holdProbe = async () => {
          entered();
          await gate;
        };
        const firstProbe = guardedQueue(c, provider, 1, undefined, "worker");
        try {
          await Promise.race([
            entering,
            firstProbe.then(() => {
              throw new Error("Probe never dispatched");
            }),
          ]);
          const blocked = await Promise.all(
            Array.from({ length: 7 }, () => guardedQueue(c, provider, 1, undefined, "worker")),
          );
          expect(
            blocked.every(
              (r) =>
                (r.deferred === "CIRCUIT_OPEN" || r.deferred === "TRANSPORT_BUSY") &&
                r.synced === 0 &&
                r.retried === 0,
            ),
          ).toBe(true);
          expect(blocked.some((r) => r.deferred === "CIRCUIT_OPEN")).toBe(true);
          expect(calls - beforeProbe).toBe(1);
        } finally {
          release();
          holdProbe = undefined;
          await firstProbe;
        }
        expect(await firstProbe).toMatchObject({ synced: 1 });
        // Three consecutive transient failures => circuit opens.
        error = new GoogleSyncError("HTTP_503", true);
        // limit 1 ensures exact failure count before circuit opens
        for (let i = 0; i < 3; i++)
          expect(await guardedQueue(c, provider, 1, undefined, "worker")).toMatchObject({
            retried: 1,
            synced: 0,
          });
        const denied503 = await openBurst();
        await expire();
        error = undefined;
        expect(await guardedQueue(c, provider, 1, undefined, "worker")).toMatchObject({
          synced: 1,
        });
        let rounds = 0,
          busy = 0;
        const drainStarted = performance.now();
        const drainLatenciesStart = latencies.length;
        while (successes.size < due && rounds < 60) {
          rounds++;
          const res = await Promise.all(Array.from({ length: 8 }, process));
          busy += res.filter((r) => r.deferred === "TRANSPORT_BUSY").length;
          expect(res.reduce((n, r) => n + r.failed + r.retried, 0)).toBe(0);
          expect(res.reduce((n, r) => n + r.synced, 0)).toBeGreaterThan(0);
        }
        const drainMs = performance.now() - drainStarted;
        expect(successes.size).toBe(due);
        expect(calls).toBe(due + 4);
        expect(peak).toBeLessThanOrEqual(3);
        expect(peak).toBe(3);
        expect(busy).toBeGreaterThan(0);
        const rows = await issuanceRows(t.id);
        expect(
          rows.filter(
            (r) =>
              r.status === "SYNCED" &&
              r.last_state === "INACTIVE" &&
              r.synced_version === r.desired_version,
          ),
        ).toHaveLength(total);
        expect(rows.filter((r) => r.last_synced_at !== null)).toHaveLength(due);
        expect(rows.filter((r) => r.last_synced_at === null && r.attempts === 0)).toHaveLength(
          total - due,
        );
        const guard = (
          await db.execute(
            sql`SELECT trips,failures,open_until FROM public.loyalty_google_issuer_guard WHERE issuer_key=${key}`,
          )
        ).rows[0];
        expect(guard).toMatchObject({ trips: "2", failures: 0, open_until: null });
        const slots = await db.execute(
          sql`SELECT 1 FROM public.loyalty_google_transport_slots WHERE issuer_key=${key}`,
        );
        expect(slots.rowCount).toBe(0);
        console.info(
          "[wallet-queue-load]",
          JSON.stringify({
            total,
            due,
            successful: successes.size,
            providerCalls: calls,
            peakConcurrent: peak,
            simulatedProviderDelayMs: 20,
            workers: 8,
            denied429,
            denied503,
            busy,
            rounds,
            drainMs: Number(drainMs.toFixed(2)),
            elapsedMs: Number((performance.now() - started).toFixed(2)),
            ...summarizeTimings(latencies.slice(drainLatenciesStart)),
            providerContacted: false,
          }),
        );
      } finally {
        await db.execute(
          sql`DELETE FROM public.loyalty_google_issuer_guard WHERE issuer_key=${key}`,
        );
      }
    });
  },
  60000,
);

async function activeWalletWaves(balances: number[]) {
  const { localPerformanceDatabase } = await import("../scripts/performance-baseline-utils");
  localPerformanceDatabase(process.env.DATABASE_URL, process.env.DEMO_SEED_CONFIRM);
  const { runWalletChildren } = await import("./helpers/wallet-load-processes");
  const issuer = BigInt("0x" + randomUUID().replace(/-/g, "").slice(0, 16)).toString(),
    c = { ...config, issuer, classId: issuer + ".active" };
  const fixtures: { id: string; tenantId: string; clientId: string }[] = [];
  const recurse = async (left: number): Promise<void> => {
    if (left > 0)
      return withGoogleFixture(async ({ t, s, p }) => {
        const id = await registerGoogleCard(s, p, c);
        fixtures.push({ id, tenantId: t.id, clientId: p.clientId });
        await recurse(left - 1);
      });
    const batches = Array.from({ length: 4 }, () => ({
      mode: "queue" as const,
      issuer,
      classId: c.classId,
    }));
    let previous = 0;
    for (const balance of balances) {
      for (const f of fixtures)
        await db.execute(
          sql`INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason) VALUES(${f.tenantId}::uuid,${f.clientId}::uuid,'BONUS',${balance - previous},'load fixture')`,
        );
      previous = balance;
      const started = performance.now(),
        results = await runWalletChildren(batches);
      expect(new Set(results.map((r) => r.pid)).size).toBe(4);
      expect(results.every((r) => r.poolMax === 5 && r.unexpected === 0)).toBe(true);
      const success = results.flatMap((r) => r.successes);
      expect(success).toHaveLength(fixtures.length);
      // The children share the same local host wall clock. End-exclusive
      // intervals measure simultaneous simulated dispatches across PIDs.
      const peak = Math.max(
        ...success.map(
          (at) =>
            success.filter((r) => r.startedAt <= at.startedAt && r.endedAt > at.startedAt).length,
        ),
      );
      expect(peak).toBeLessThanOrEqual(3);
      expect(peak).toBeGreaterThan(0);
      expect(new Set(success.map((r) => r.id))).toEqual(
        new Set(fixtures.map((f) => issuer + ".bt_" + f.id)),
      );
      expect(success.every((r) => r.state === "ACTIVE" && r.balance === balance)).toBe(true);
      const rows = (
        await db.execute(
          sql`SELECT count(*)::int AS n FROM public.loyalty_google_sync WHERE issuer_id=${issuer} AND class_id=${c.classId} AND status='SYNCED' AND last_state='ACTIVE' AND last_balance=${balance} AND synced_version=desired_version`,
        )
      ).rows[0];
      expect(rows.n).toBe(fixtures.length);
      expect(
        (
          await db.execute(
            sql`SELECT 1 FROM public.loyalty_google_transport_slots WHERE issuer_key=${walletIssuerKey(issuer)}`,
          )
        ).rowCount,
      ).toBe(0);
      console.info(
        "[wallet-multiprocess-active]",
        JSON.stringify({
          processes: 4,
          poolMax: 5,
          successful: success.length,
          peakConcurrent: peak,
          balance,
          busy: results.reduce((n, r) => n + r.busy, 0),
          elapsedMs: Math.round(performance.now() - started),
        }),
      );
    }
  };
  try {
    await recurse(12);
  } finally {
    await db.execute(
      sql`DELETE FROM public.loyalty_google_issuer_guard WHERE issuer_key=${walletIssuerKey(issuer)}`,
    );
  }
}

it.skipIf(process.env.WALLET_LOAD_QA !== "1")(
  "F05.01.13 reconciles active memberships across four processes in two waves",
  () => activeWalletWaves([5, 8]),
  90000,
);

it.skipIf(process.env.WALLET_LOAD_QA !== "1")(
  "F05.01.14 sustains ten waves of active memberships across restarted processes",
  async () => {
    const started = performance.now();
    await activeWalletWaves(Array.from({ length: 10 }, (_, i) => i + 1));
    console.info(
      "[wallet-sustained]",
      JSON.stringify({
        waves: 10,
        processesPerWave: 4,
        successful: 120,
        elapsedMs: Math.round(performance.now() - started),
        providerContacted: false,
      }),
    );
  },
  120000,
);

it("F05.01.14 exhausts a crashed final attempt without dispatch, but preserves a newer revocation", async () => {
  await withGoogleFixture(async ({ s, p }) => {
    const id = await registerGoogleCard(s, p, config);
    const provider = {
      sync: vi.fn<(id: string, state: WalletState) => Promise<void>>().mockResolvedValue(undefined),
    };
    const row = async () =>
      (await db.execute(sql`SELECT * FROM public.loyalty_google_sync WHERE id=${id}::uuid`))
        .rows[0];
    const abandoned = async () =>
      db.execute(
        sql`UPDATE public.loyalty_google_sync SET status='PROCESSING',attempts=8,claimed_version=desired_version,lease_token=${randomUUID()}::uuid,lease_until=now()-interval '1 second',next_attempt_at=now() WHERE id=${id}::uuid`,
      );
    await abandoned();
    expect(await processGoogleWalletJobs(config, provider, 1, id)).toMatchObject({
      failed: 1,
      synced: 0,
    });
    expect(provider.sync).not.toHaveBeenCalled();
    expect(await row()).toMatchObject({
      status: "FAILED",
      attempts: 8,
      last_error: "REMOTE_WRITE_UNCERTAIN",
      lease_token: null,
    });
    expect(await processGoogleWalletJobs(config, provider, 1, id)).toMatchObject({
      failed: 0,
      synced: 0,
    });
    await abandoned();
    await db.execute(
      sql`SELECT public.loyalty_google_revoke_identity(${s.sub}::uuid,${p.tenantId}::uuid,${p.clientId}::uuid,'CLIENT_REQUEST')`,
    );
    expect(await row()).toMatchObject({ status: "PROCESSING", attempts: 8, card_id: null });
    expect(await processGoogleWalletJobs(config, provider, 1, id)).toMatchObject({
      synced: 1,
      failed: 0,
    });
    expect(provider.sync).toHaveBeenCalledTimes(1);
    expect(provider.sync.mock.lastCall?.[1]).toMatchObject({ state: "INACTIVE", balance: 0 });
    expect(await row()).toMatchObject({
      status: "SYNCED",
      attempts: 0,
      card_id: null,
      revocation_reason: "CLIENT_REQUEST",
      last_state: "INACTIVE",
    });
  });
});

it("F05.01.14 tolerates legacy unknown claim revision once and records the new version", async () => {
  await withGoogleFixture(async ({ s, p }) => {
    const id = await registerGoogleCard(s, p, config);
    await db.execute(
      sql`UPDATE public.loyalty_google_sync SET status='PROCESSING',attempts=8,claimed_version=NULL,lease_token=${randomUUID()}::uuid,lease_until=now()-interval '1 second',next_attempt_at=now() WHERE id=${id}::uuid`,
    );
    const provider = {
      sync: vi.fn(async () => {
        const row = (
          await db.execute(
            sql`SELECT attempts,claimed_version,desired_version FROM public.loyalty_google_sync WHERE id=${id}::uuid`,
          )
        ).rows[0];
        expect(row.attempts).toBe(1);
        expect(row.claimed_version).toBe(row.desired_version);
      }),
    };
    expect(await processGoogleWalletJobs(config, provider, 1, id)).toMatchObject({ synced: 1 });
    expect(provider.sync).toHaveBeenCalledTimes(1);
  });
});

it.skipIf(process.env.WALLET_LOAD_QA !== "1")(
  "F05.01.14 recovers real killed workers and stops the ninth dispatch for one revocation",
  async () => {
    const { localPerformanceDatabase } = await import("../scripts/performance-baseline-utils");
    localPerformanceDatabase(process.env.DATABASE_URL, process.env.DEMO_SEED_CONFIRM);
    const { killWalletAfterDispatch } = await import("./helpers/wallet-crash-process");
    await withGoogleFixture(async ({ s, p }) => {
      const issuer = BigInt("0x" + randomUUID().replace(/-/g, "").slice(0, 16)).toString(),
        c = { ...config, issuer, classId: issuer + ".crash" },
        key = walletIssuerKey(issuer);
      const id = await registerGoogleCard(s, p, c),
        row = async () =>
          (await db.execute(sql`SELECT * FROM public.loyalty_google_sync WHERE id=${id}::uuid`))
            .rows[0];
      const provider = {
        sync: vi
          .fn<(id: string, state: WalletState) => Promise<void>>()
          .mockResolvedValue(undefined),
      };
      const expire = async () => {
        await db.execute(
          sql`UPDATE public.loyalty_google_sync SET lease_until=now()-interval '1 second' WHERE id=${id}::uuid AND status='PROCESSING'`,
        );
        await db.execute(
          sql`UPDATE public.loyalty_google_transport_slots SET expires_at=now()-interval '1 second' WHERE issuer_key=${key}`,
        );
      };
      try {
        expect(await guardedQueue(c, provider, 1, id, "worker")).toMatchObject({ synced: 1 });
        await db.execute(
          sql`SELECT public.loyalty_google_revoke_identity(${s.sub}::uuid,${p.tenantId}::uuid,${p.clientId}::uuid,'CLIENT_REQUEST')`,
        );
        const started = performance.now();
        for (let attempt = 1; attempt <= 8; attempt++) {
          const sent = await killWalletAfterDispatch({ issuer, classId: c.classId, id });
          expect(sent).toEqual({ id: issuer + ".bt_" + id, state: "INACTIVE", balance: 0 });
          const pending = await row();
          expect(pending).toMatchObject({
            status: "PROCESSING",
            attempts: attempt,
            card_id: null,
            last_state: "ACTIVE",
          });
          expect(pending.claimed_version).toBe(pending.desired_version);
          // A crashed process has not released its durable leases. Wait naturally
          // in real operations; advance only these synthetic records here.
          expect(await guardedQueue(c, provider, 1, id, "worker")).toMatchObject({
            synced: 0,
            failed: 0,
            retried: 0,
          });
          expect(provider.sync).toHaveBeenCalledTimes(1);
          await expire();
        }
        expect(await guardedQueue(c, provider, 1, id, "worker")).toMatchObject({
          failed: 1,
          synced: 0,
        });
        const failed = await row();
        expect(failed).toMatchObject({
          status: "FAILED",
          attempts: 8,
          lease_token: null,
          last_error: "REMOTE_WRITE_UNCERTAIN",
          card_id: null,
          revocation_reason: "CLIENT_REQUEST",
        });
        expect(provider.sync).toHaveBeenCalledTimes(1);
        const evidence = await readContinuity(pool);
        expect(
          evidence.signals.some(
            (x) => x.code === "GOOGLE_WALLET_REVOCATION_FAILED" && x.severity === "CRITICAL",
          ),
        ).toBe(true);
        // Operator-authorized fixture recovery; same version and reason, no new
        // object or card linkage. Do not add an unauthenticated recovery API.
        expect(
          (
            await db.execute(
              sql`UPDATE public.loyalty_google_sync SET status='PENDING',attempts=0,next_attempt_at=now() WHERE id=${id}::uuid AND desired_version=${String(failed.desired_version)}::bigint AND status='FAILED' AND lease_token IS NULL AND last_error='REMOTE_WRITE_UNCERTAIN' RETURNING id`,
            )
          ).rowCount,
        ).toBe(1);
        expect(await guardedQueue(c, provider, 1, id, "worker")).toMatchObject({ synced: 1 });
        expect(provider.sync.mock.lastCall?.[1]).toMatchObject({ state: "INACTIVE", balance: 0 });
        expect(await row()).toMatchObject({
          status: "SYNCED",
          card_id: null,
          last_state: "INACTIVE",
          attempts: 0,
        });
        expect(
          (
            await db.execute(
              sql`SELECT 1 FROM public.loyalty_google_transport_slots WHERE issuer_key=${key} AND expires_at>now()`,
            )
          ).rowCount,
        ).toBe(0);
        console.info(
          "[wallet-crash-recovery]",
          JSON.stringify({
            killedProcesses: 8,
            unexpectedDispatches: 0,
            terminalFailures: 1,
            operatorRecoveries: 1,
            elapsedMs: Math.round(performance.now() - started),
            providerContacted: false,
          }),
        );
      } finally {
        await db.execute(
          sql`DELETE FROM public.loyalty_google_issuer_guard WHERE issuer_key=${key}`,
        );
      }
    });
  },
  90000,
);

it.skipIf(process.env.WALLET_LOAD_QA !== "1")(
  "F05.01.14 preserves a killed cron claim until authorized review and reconciles a newer revocation",
  async () => {
    const { localPerformanceDatabase } = await import("../scripts/performance-baseline-utils");
    localPerformanceDatabase(process.env.DATABASE_URL, process.env.DEMO_SEED_CONFIRM);
    const { killWalletAfterDispatch } = await import("./helpers/wallet-crash-process");
    const { withCronJob } = await import("@/lib/cron/store");
    const { execFile } = await import("node:child_process"),
      { promisify } = await import("node:util");
    const runScript = promisify(execFile);
    await withGoogleFixture(async ({ s, p }) => {
      const issuer = BigInt("0x" + randomUUID().replace(/-/g, "").slice(0, 16)).toString(),
        c = { ...config, issuer, classId: issuer + ".cron" },
        key = walletIssuerKey(issuer),
        id = await registerGoogleCard(s, p, c);
      const provider = {
        sync: vi
          .fn<(id: string, state: WalletState) => Promise<void>>()
          .mockResolvedValue(undefined),
      };
      // Isolated test DB: no existing running claims for this key.
      expect(
        (
          await db.execute(
            sql`SELECT 1 FROM public.cron_job_runs WHERE job_key='google-wallet' AND status='RUNNING'`,
          )
        ).rowCount,
      ).toBe(0);
      const before = (await db.execute(sql`SELECT clock_timestamp() AS stamp`)).rows[0]
        .stamp as Date;
      let runId: string | undefined;
      try {
        await db.execute(
          sql`UPDATE public.loyalty_google_sync SET attempts=7 WHERE id=${id}::uuid`,
        );
        expect(
          await killWalletAfterDispatch({ issuer, classId: c.classId, id, cron: true }),
        ).toEqual({ id: issuer + ".bt_" + id, state: "ACTIVE", balance: 0 });
        const run = (
          await db.execute(
            sql`SELECT id,status FROM public.cron_job_runs WHERE job_key='google-wallet' AND status='RUNNING'`,
          )
        ).rows[0];
        runId = String(run.id);
        expect(run.status).toBe("RUNNING");
        const work = () => guardedQueue(c, provider, 1, id, "worker");
        expect(await withCronJob("google-wallet", work)).toEqual({
          acquired: false,
          reason: "already_running",
        });
        await db.execute(
          sql`UPDATE public.cron_job_runs SET started_at=now()-interval '16 minutes' WHERE id=${runId}::uuid`,
        );
        // A later revocation is legitimate new work, even though the abandoned
        // worker had exhausted the old revision's budget.
        await db.execute(
          sql`SELECT public.loyalty_google_revoke_identity(${s.sub}::uuid,${p.tenantId}::uuid,${p.clientId}::uuid,'CLIENT_REQUEST')`,
        );
        await db.execute(
          sql`UPDATE public.loyalty_google_sync SET lease_until=now()-interval '1 second' WHERE id=${id}::uuid`,
        );
        await db.execute(
          sql`UPDATE public.loyalty_google_transport_slots SET expires_at=now()-interval '1 second' WHERE issuer_key=${key}`,
        );
        expect(await withCronJob("google-wallet", work)).toEqual({
          acquired: false,
          reason: "stale_requires_review",
        });
        expect(provider.sync).not.toHaveBeenCalled();
        const env = { ...process.env, CRON_RECOVERY_CONFIRM: "" };
        await expect(
          runScript(process.execPath, ["--import", "tsx", "scripts/cron-recover.ts", runId], {
            env,
            timeout: 10000,
          }),
        ).rejects.toThrow();
        expect(
          (await db.execute(sql`SELECT status FROM public.cron_job_runs WHERE id=${runId}::uuid`))
            .rows[0].status,
        ).toBe("RUNNING");
        const confirmed = {
          ...env,
          CRON_RECOVERY_CONFIRM: "WORKER_STOPPED_AND_EFFECTS_RECONCILED",
        };
        await runScript(process.execPath, ["--import", "tsx", "scripts/cron-recover.ts", runId], {
          env: confirmed,
          timeout: 10000,
        });
        expect(
          (
            await db.execute(
              sql`SELECT status,error_code FROM public.cron_job_runs WHERE id=${runId}::uuid`,
            )
          ).rows[0],
        ).toMatchObject({ status: "ABANDONED", error_code: "OPERATOR_RECONCILED" });
        expect(
          (
            await db.execute(
              sql`SELECT 1 FROM public.audit_logs WHERE action='CRON_JOB_RECONCILED' AND entity_id=${runId}`,
            )
          ).rowCount,
        ).toBe(1);
        await expect(
          runScript(process.execPath, ["--import", "tsx", "scripts/cron-recover.ts", runId], {
            env: confirmed,
            timeout: 10000,
          }),
        ).rejects.toThrow();
        expect(await withCronJob("google-wallet", work)).toMatchObject({
          acquired: true,
          result: { synced: 1, failed: 0 },
        });
        expect(provider.sync).toHaveBeenCalledTimes(1);
        expect(provider.sync.mock.lastCall?.[1]).toMatchObject({ state: "INACTIVE", balance: 0 });
        expect(
          (
            await db.execute(
              sql`SELECT status,card_id,last_state,attempts,revocation_reason FROM public.loyalty_google_sync WHERE id=${id}::uuid`,
            )
          ).rows[0],
        ).toMatchObject({
          status: "SYNCED",
          card_id: null,
          last_state: "INACTIVE",
          attempts: 0,
          revocation_reason: "CLIENT_REQUEST",
        });
        console.info(
          "[wallet-cron-recovery]",
          JSON.stringify({
            killedProcesses: 1,
            blockedBeforeReview: 2,
            unauthorizedRecoveryRejected: true,
            repeatedRecoveryRejected: true,
            auditedRecoveries: 1,
            syncedNewRevocation: 1,
            providerContacted: false,
          }),
        );
      } finally {
        if (runId)
          await db.execute(
            sql`DELETE FROM public.audit_logs WHERE action='CRON_JOB_RECONCILED' AND entity_id=${runId}`,
          );
        await db.execute(
          sql`DELETE FROM public.cron_job_runs WHERE job_key='google-wallet' AND (started_at>=${new Date(before).toISOString()}::timestamptz OR id=${runId ?? null}::uuid)`,
        );
        await db.execute(
          sql`DELETE FROM public.loyalty_google_issuer_guard WHERE issuer_key=${key}`,
        );
      }
    });
  },
  60000,
);

it("F05.01.15 refuses stale confirmed passes during a circuit outage and confirms fresh balance on recovery", async () => {
  await withGoogleFixture(async ({ t, s, p, owner }) => {
    await db
      .update(loyaltyPrograms)
      .set({ expiryDays: 1 })
      .where(eq(loyaltyPrograms.tenantId, t.id));
    await awardLoyaltyPoints({ ...p, actorUserId: owner.id, points: 15, reason: "QA pilot" });
    await withIssuanceTransport(async (sim) => {
      cookie.value = await signRecordedSession(s);
      const ref = await referenceFrom(await issueWallet(walletRequest(p)));
      const [initial] = await issuanceRows(t.id);
      expect(initial).toMatchObject({ status: "SYNCED", last_balance: 15 });
      await db.execute(sql`UPDATE public.loyalty_google_issuer_guard SET open_until=now()+interval '2 minutes'
        WHERE issuer_key=${walletIssuerKey(qaConfig.issuer)}`);
      const calls = sim.calls.length;
      // A confirmed, fresh reference is still usable without another provider call.
      expect(await referenceFrom(await issueWallet(walletRequest(p)))).toBe(ref);
      expect(sim.calls).toHaveLength(calls);
      // A natural deadline crossed during an outage cannot yield a stale save link.
      await db.execute(sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now()-interval '1 second'
        WHERE id=${initial.id}::uuid`);
      const due = await issueWallet(walletRequest(p));
      expect(due.status).toBe(503);
      expect(await due.json()).not.toHaveProperty("url");
      // Independent balance predicate also rejects an inconsistent future schedule.
      await db.execute(sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now()+interval '1 hour'
        WHERE id=${initial.id}::uuid`);
      await db.execute(sql`UPDATE public.loyalty_point_lots SET expires_at=now()-interval '1 second'
        WHERE tenant_id=${p.tenantId}::uuid AND client_id=${p.clientId}::uuid`);
      const stale = await issueWallet(walletRequest(p));
      expect(stale.status).toBe(503);
      expect(await stale.json()).not.toHaveProperty("url");
      expect(sim.calls).toHaveLength(calls);
      expect((await issuanceRows(t.id))[0]).toMatchObject({ status: "SYNCED", last_balance: 15 });
      await db.execute(sql`UPDATE public.loyalty_google_issuer_guard SET open_until=now()-interval '1 second'
        WHERE issuer_key=${walletIssuerKey(qaConfig.issuer)}`);
      await db.execute(sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now()
        WHERE id=${initial.id}::uuid`);
      expect(await referenceFrom(await issueWallet(walletRequest(p)))).toBe(ref);
      expect((await issuanceRows(t.id))[0]).toMatchObject({ status: "SYNCED", last_balance: 0 });
      expect(sim.objects.get(ref)).toMatchObject({ loyaltyPoints: { balance: { int: 0 } } });
    });
  });
});

it("F05.01.15 detects expiry drift, foreign scope, backoff revocations and uncertain writes without any mutation or identifiers", async () => {
  const { readWalletPilotAudit } = await import("../scripts/wallet-pilot-audit");
  await withGoogleFixture(async ({ t, s, p, owner }) => {
    const issuer = BigInt("0x" + randomUUID().replace(/-/g, "").slice(0, 16)).toString();
    const c = { ...config, issuer, classId: issuer + ".pilot" };
    await db
      .update(loyaltyPrograms)
      .set({ expiryDays: 1 })
      .where(eq(loyaltyPrograms.tenantId, t.id));
    await awardLoyaltyPoints({ ...p, actorUserId: owner.id, points: 7, reason: "pilot fixture" });
    const id = await registerGoogleCard(s, p, c);
    const provider = {
      sync: vi.fn<(id: string, state: WalletState) => Promise<void>>().mockResolvedValue(undefined),
    };
    const baseline = await readWalletPilotAudit(pool, c);
    expect(baseline.status).toBe("NO_GO");
    expect(baseline.counts.pending).toBe(1);
    await processGoogleWalletJobs(c, provider, 1, id);
    const healthy = await readWalletPilotAudit(pool, c);
    expect(healthy.status).toBe("LOCAL_READY");
    expect(healthy.counts).toMatchObject({
      scoped: 1,
      confirmedActive: 1,
      identityMismatch: 0,
      balanceMismatch: 0,
      stateMismatch: 0,
    });
    const invalidIdentity = await db.execute(sql`INSERT INTO public.loyalty_google_sync
      (tenant_id,client_id,user_id,card_id,issuer_id,class_id,status,desired_version,synced_version,last_state,last_balance,last_synced_at,next_attempt_at)
      SELECT tenant_id,client_id,gen_random_uuid(),card_id,issuer_id,class_id,'SYNCED',1,1,'INACTIVE',0,now(),now()+interval '1 hour'
      FROM public.loyalty_google_sync WHERE id=${id}::uuid RETURNING id`);
    const identityAudit = await readWalletPilotAudit(pool, c);
    expect(identityAudit.counts.identityMismatch).toBe(1);
    expect(identityAudit.status).toBe("NO_GO");
    await db.execute(
      sql`DELETE FROM public.loyalty_google_sync WHERE id=${invalidIdentity.rows[0].id}::uuid`,
    );
    await db.execute(sql`UPDATE public.loyalty_point_lots SET expires_at=now()-interval '1 second'
      WHERE tenant_id=${p.tenantId}::uuid AND client_id=${p.clientId}::uuid`);
    const drift = await readWalletPilotAudit(pool, c);
    expect(drift.status).toBe("NO_GO");
    expect(drift.counts.balanceMismatch).toBe(1);
    expect(drift.blockers).toContain("balanceMismatch");
    expect((await issuanceRows(t.id))[0].last_balance).toBe(7);
    const foreign = { ...c, classId: issuer + ".other" };
    expect((await readWalletPilotAudit(pool, foreign)).counts.foreignObligations).toBe(1);
    // Historical detached row with unknown revocation date has its own review bucket.
    const prev = await readContinuity(pool);
    await db.execute(sql`INSERT INTO public.loyalty_google_sync
      (tenant_id,client_id,user_id,issuer_id,class_id,last_state,revoked_at,revocation_reason,next_attempt_at,last_error)
      VALUES (${p.tenantId}::uuid,${p.clientId}::uuid,${s.sub}::uuid,${issuer},${c.classId},'ACTIVE',
        now()-interval '46 minutes','CLIENT_REQUEST',now()+interval '2 hours','REMOTE_WRITE_UNCERTAIN'),
      (${p.tenantId}::uuid,${p.clientId}::uuid,${s.sub}::uuid,${issuer},${c.classId},'ACTIVE',
        NULL,NULL,now()+interval '2 hours',NULL)`);
    const bad = await readWalletPilotAudit(pool, c);
    expect(bad.counts).toMatchObject({
      scoped: 3,
      overdueRevocations: 1,
      unknownRevocationAge: 1,
      uncertainWrites: 1,
    });
    const panel = await readContinuity(pool);
    expect(panel.evidence?.googleWallet?.revocationsOverdue).toBe(
      prev.evidence!.googleWallet.revocationsOverdue + 1,
    );
    expect(panel.evidence?.googleWallet?.revocationsAgeUnknown).toBe(
      prev.evidence!.googleWallet.revocationsAgeUnknown + 1,
    );
    expect(panel.evidence?.googleWallet?.uncertainWrites).toBe(
      prev.evidence!.googleWallet.uncertainWrites + 1,
    );
    expect(panel.signals).toEqual(
      expect.arrayContaining([
        {
          code: "GOOGLE_WALLET_REVOCATION_OVERDUE",
          severity: "CRITICAL",
          count: expect.any(Number),
        },
        {
          code: "GOOGLE_WALLET_REVOCATION_AGE_UNKNOWN",
          severity: "REVIEW",
          count: expect.any(Number),
        },
        { code: "GOOGLE_WALLET_WRITE_UNCERTAIN", severity: "WARNING", count: expect.any(Number) },
      ]),
    );
    expect(JSON.stringify(bad)).not.toContain(id);
    expect(JSON.stringify(bad)).not.toContain(s.email);
    expect(JSON.stringify(bad)).not.toContain(issuer);
    expect(JSON.stringify(panel)).not.toContain(id);
    expect(provider.sync).toHaveBeenCalledTimes(1);
    const snapshot = await issuanceRows(t.id);
    await readWalletPilotAudit(pool, c);
    expect(await issuanceRows(t.id)).toEqual(snapshot);
    await db.execute(sql`UPDATE public.loyalty_google_sync SET next_attempt_at=now()
      WHERE tenant_id=${t.id}::uuid`);
    expect(await processGoogleWalletJobs(c, provider, 3)).toMatchObject({ synced: 3 });
    expect((await readWalletPilotAudit(pool, c)).status).toBe("LOCAL_READY");
  });
});

it("F05.01.15 rejects corrupt revisions, incomplete leases and negative confirmed balances at the database boundary", async () => {
  await withGoogleFixture(async ({ s, p }) => {
    const id = await registerGoogleCard(s, p, config);
    for (const change of [
      "desired_version=0",
      "synced_version=-1",
      "lease_token=gen_random_uuid()",
      "lease_until=now()",
      "last_balance=-1",
      "status='SYNCED'",
    ]) {
      // Constant test-only SQL fragments; identifiers remain parameterized.
      await expect(
        pool.query("UPDATE public.loyalty_google_sync SET " + change + " WHERE id=$1", [id]),
      ).rejects.toMatchObject({ code: "23514" });
    }
    expect(
      (
        await pool.query(
          "SELECT desired_version,synced_version,lease_token,lease_until,last_balance,status FROM public.loyalty_google_sync WHERE id=$1",
          [id],
        )
      ).rows[0],
    ).toMatchObject({
      desired_version: "1",
      synced_version: "0",
      lease_token: null,
      lease_until: null,
      last_balance: null,
      status: "PENDING",
    });
  });
});

it.skipIf(process.env.WALLET_LOAD_QA !== "1")(
  "F05.01.17 verifies a consistent launch snapshot and detects injected operational and ACL incidents",
  async () => {
    const { readWalletLaunchAudit, walletLaunchInput } =
      await import("../scripts/wallet-launch-audit");
    const { localPerformanceDatabase } = await import("../scripts/performance-baseline-utils");
    const connectionString = localPerformanceDatabase(
      process.env.DATABASE_URL,
      process.env.DEMO_SEED_CONFIRM,
    );
    await withGoogleFixture(async ({ t, s, p }) => {
      const issuer = BigInt("0x" + randomUUID().replace(/-/g, "").slice(0, 16)).toString();
      const c = { ...config, issuer, classId: issuer + ".launch" };
      const id = await registerGoogleCard(s, p, c);
      const provider = { sync: vi.fn().mockResolvedValue(undefined) };
      await processGoogleWalletJobs(c, provider, 1, id);
      const target = walletLaunchInput({
        NODE_ENV: "test",
        DATABASE_URL: connectionString,
        DEMO_SEED_CONFIRM: "DISPOSABLE_LOCAL_DATABASE",
        GOOGLE_WALLET_QA_CONFIRM: "ISOLATED_QA_ONLY",
        LOYALTY_WALLET_ENABLED: "false",
        GOOGLE_WALLET_SYNC_MODE: "disabled",
        LOYALTY_SCHEDULES_ENABLED: "false",
        PAYMENTS_MODE: "sandbox",
        NOTIFICATIONS_MODE: "sandbox",
        GOOGLE_WALLET_ISSUER_ID: issuer,
        GOOGLE_WALLET_CLASS_ID: c.classId,
        GOOGLE_WALLET_SERVICE_EMAIL: "synthetic@barber-qa.iam.gserviceaccount.com",
        GOOGLE_WALLET_PRIVATE_KEY: c.key,
        APP_URL: "https://example.invalid",
        CRON_SECRET: "synthetic-local-fixture-only-secret-1234567890",
      });
      if (!target.ok) throw Error("FIXTURE_CONFIG_INVALID");
      const key = walletIssuerKey(issuer);
      const before = await issuanceRows(t.id);
      const cron = randomUUID();
      const stale = randomUUID();
      try {
        await db.execute(sql`INSERT INTO public.cron_job_runs(id,job_key,status,started_at,finished_at)
          VALUES(${cron}::uuid,'google-wallet','SUCCEEDED',now()-interval '1 minute',now())`);
        const healthy = await readWalletLaunchAudit(pool, target);
        expect(healthy).toMatchObject({
          localStatus: "LOCAL_READY",
          productionStatus: "NO_GO",
          blockers: [],
          providerContacted: false,
          productionAuthorized: false,
          health: { aclFindings: 0, cronHealthy: true, migrationsMatched: true },
        });
        await db.execute(sql`INSERT INTO public.loyalty_google_issuer_guard(issuer_key,issue_window,issued,open_until)
          VALUES(${key},date_bin(interval '15 minutes',now(),'1970-01-01 UTC'::timestamptz),240,now()+interval '5 minutes')`);
        await db.execute(sql`INSERT INTO public.loyalty_google_tenant_guard(issuer_key,tenant_key,issue_window,issued)
          VALUES(${key},repeat('b',64),date_bin(interval '15 minutes',now(),'1970-01-01 UTC'::timestamptz),60)`);
        await db.execute(sql`INSERT INTO public.loyalty_google_transport_slots(issuer_key,slot,token,generation,probe,expires_at)
          VALUES(${key},1,gen_random_uuid(),0,false,now()+interval '1 minute')`);
        await db.execute(sql`INSERT INTO public.cron_job_runs(id,job_key,status,started_at)
          VALUES(${stale}::uuid,'google-wallet','RUNNING',now()-interval '16 minutes')`);
        await db.execute(sql`GRANT SELECT(last_balance) ON public.loyalty_google_sync TO anon`);
        await db.execute(
          sql`GRANT EXECUTE ON FUNCTION public.loyalty_google_revoke_identity(uuid,uuid,uuid,text) TO PUBLIC`,
        );
        const bad = await readWalletLaunchAudit(pool, target);
        expect(bad).toMatchObject({
          localStatus: "NO_GO",
          productionStatus: "NO_GO",
          blockers: expect.arrayContaining([
            "DATABASE_ACCESS",
            "ISSUER_CIRCUIT",
            "ADMISSION_SATURATED",
            "TRANSPORT_IN_FLIGHT",
            "CRON_UNHEALTHY",
          ]),
          health: {
            aclFindings: expect.any(Number),
            activeSlots: 1,
            cronRunning: 1,
            issuerLimited: 1,
            tenantsLimited: 1,
          },
        });
        expect(Number(bad.health.aclFindings)).toBeGreaterThanOrEqual(2);
        expect(JSON.stringify(bad)).not.toContain(issuer);
        expect(JSON.stringify(bad)).not.toContain(s.email);
        expect(JSON.stringify(bad)).not.toContain(id);
        expect(JSON.stringify(bad)).not.toContain("PRIVATE KEY");
        expect(await issuanceRows(t.id)).toEqual(before);
        await db.execute(
          sql`DELETE FROM public.loyalty_google_issuer_guard WHERE issuer_key=${key}`,
        );
        await db.execute(sql`DELETE FROM public.cron_job_runs WHERE id=${stale}::uuid`);
        await db.execute(sql`REVOKE SELECT(last_balance) ON public.loyalty_google_sync FROM anon`);
        await db.execute(
          sql`REVOKE EXECUTE ON FUNCTION public.loyalty_google_revoke_identity(uuid,uuid,uuid,text) FROM PUBLIC`,
        );
        const recovered = await readWalletLaunchAudit(pool, target);
        expect(recovered).toMatchObject({
          localStatus: "LOCAL_READY",
          productionStatus: "NO_GO",
          blockers: [],
        });
        expect(provider.sync).toHaveBeenCalledTimes(1);
        // Dashboard must not count a future-dated detached confirmation as completed.
        await db.execute(sql`INSERT INTO public.loyalty_google_sync
          (tenant_id,client_id,user_id,issuer_id,class_id,status,desired_version,synced_version,last_state,last_balance,last_synced_at,revoked_at,revocation_reason,next_attempt_at)
          VALUES(${p.tenantId}::uuid,${p.clientId}::uuid,${s.sub}::uuid,${issuer},${c.classId},'SYNCED',1,1,'INACTIVE',0,
          now()+interval '1 hour',now()-interval '46 minutes','CLIENT_REQUEST',now()+interval '1 day')`);
        expect((await readContinuity(pool)).signals).toEqual(
          expect.arrayContaining([
            {
              code: "GOOGLE_WALLET_REVOCATION_OVERDUE",
              severity: "CRITICAL",
              count: expect.any(Number),
            },
          ]),
        );
        expect((await readWalletLaunchAudit(pool, target)).blockers).toContain("PILOT_NO_GO");
        console.log(
          "[wallet-launch]",
          JSON.stringify({
            healthy: healthy.localStatus,
            incident: bad.localStatus,
            recovered: recovered.localStatus,
            productionStatus: recovered.productionStatus,
            providerContacted: false,
          }),
        );
      } finally {
        await db.execute(sql`REVOKE SELECT(last_balance) ON public.loyalty_google_sync FROM anon`);
        await db.execute(
          sql`REVOKE EXECUTE ON FUNCTION public.loyalty_google_revoke_identity(uuid,uuid,uuid,text) FROM PUBLIC`,
        );
        await db.execute(
          sql`DELETE FROM public.loyalty_google_issuer_guard WHERE issuer_key=${key}`,
        );
        await db.execute(
          sql`DELETE FROM public.cron_job_runs WHERE id IN (${cron}::uuid,${stale}::uuid)`,
        );
      }
    });
  },
  30000,
);
