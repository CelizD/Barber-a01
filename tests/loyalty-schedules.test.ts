import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sync: vi.fn(),
  dispatch: vi.fn(),
  query: vi.fn(),
  reminders: vi.fn(),
}));
vi.mock("@/db", () => ({ pool: { query: mocks.query } }));
vi.mock("@/modules/loyalty/google-wallet", () => ({ runGoogleWalletSync: mocks.sync }));
vi.mock("@/modules/loyalty/campaigns", () => ({ dispatchCampaigns: mocks.dispatch }));
vi.mock("@/modules/cron/reminders", () => ({ runUpcomingRemindersJob: mocks.reminders }));
vi.mock("@/modules/booking/service", () => ({ expirePendingDeposits: async () => 0 }));
vi.mock("@/modules/loyalty/growth", () => ({ qualifyReferrals: async () => 0 }));
vi.mock("@/modules/loyalty/automation", () => ({ runLoyaltyAutomation: async () => 0 }));
vi.mock("@/modules/loyalty/apple-wallet", () => ({ runAppleWalletSync: async () => 0 }));

import { GET as google, POST as googlePost } from "@/app/api/cron/google-wallet/route";
import { GET as campaigns, POST as campaignsPost } from "@/app/api/cron/loyalty-campaigns/route";

import { GET as reminders, POST as remindersPost } from "@/app/api/cron/reminders/route";

const secret = "local-test-secret-not-for-production";
const request = (token?: string) =>
  new Request("https://example.invalid/api/cron/test", {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("CRON_SECRET", secret);
  vi.stubEnv("LOYALTY_SCHEDULES_ENABLED", "");
  mocks.sync.mockResolvedValue({ synced: 1 });
  mocks.reminders.mockResolvedValue({ sent: 0 });
  mocks.dispatch.mockResolvedValue(2);
  mocks.query.mockResolvedValue({ rows: [{ id: "run-id" }], rowCount: 1 });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("Vercel loyalty schedules rollout", () => {
  it("preserves daily jobs, staggers new jobs, excludes Apple, and fits a 31-day Hobby budget before other projects", () => {
    const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
    expect(config.crons).toBeUndefined();
    expect(config.schedules).toEqual({
      reminders: {
        path: "/api/cron/reminders",
        schedule: "0 14 * * *",
        requestMethod: "GET",
        timezone: "UTC",
      },
      "memberships-renew": {
        path: "/api/cron/memberships-renew",
        schedule: "0 6 * * *",
        requestMethod: "GET",
        timezone: "UTC",
      },
      "google-wallet-sync": {
        path: "/api/cron/google-wallet",
        schedule: "0,30 * * * *",
        requestMethod: "GET",
        timezone: "UTC",
      },
      "loyalty-campaigns": {
        path: "/api/cron/loyalty-campaigns",
        schedule: "15,45 * * * *",
        requestMethod: "GET",
        timezone: "UTC",
      },
    });
    expect((48 * 2 + 2) * 31).toBe(3038);
    expect((48 * 2 + 2) * 31).toBeLessThan(5000);
  });
  it("requires valid cron authorization before checking the pilot flag, for GET and POST", async () => {
    for (const route of [google, googlePost, campaigns, campaignsPost]) {
      expect((await route(request())).status).toBe(401);
      expect((await route(request("incorrect"))).status).toBe(401);
      const paused = await route(request(secret));
      expect(paused.status).toBe(200);
      expect(await paused.json()).toEqual({ ok: true, skipped: "loyalty_schedules_disabled" });
    }
    vi.stubEnv("CRON_SECRET", "");
    expect((await google(request(secret))).status).toBe(503);
    expect((await campaigns(request(secret))).status).toBe(503);
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
  it("does not allow background work until explicitly enabled, then invokes only the intended workers", async () => {
    vi.stubEnv("LOYALTY_SCHEDULES_ENABLED", "false");
    expect(await (await google(request(secret))).json()).toMatchObject({
      skipped: "loyalty_schedules_disabled",
    });
    expect(await (await campaigns(request(secret))).json()).toMatchObject({
      skipped: "loyalty_schedules_disabled",
    });
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
    vi.stubEnv("LOYALTY_SCHEDULES_ENABLED", "true");
    expect(await (await google(request(secret))).json()).toEqual({
      ok: true,
      result: { synced: 1 },
    });
    expect(await (await campaigns(request(secret))).json()).toEqual({ ok: true, processed: 2 });
    expect(mocks.sync).toHaveBeenCalledTimes(1);
    expect(mocks.dispatch).toHaveBeenCalledTimes(1);
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });
  it("does not run a second wallet worker when the durable PostgreSQL claim is held", async () => {
    vi.stubEnv("LOYALTY_SCHEDULES_ENABLED", "true");
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ stale: false }] });
    expect(await (await google(request(secret))).json()).toEqual({
      ok: true,
      skipped: "already_running",
    });
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });
});

it("F05.01.17 daily reminders cannot bypass the wallet schedule pause, for GET or POST", async () => {
  for (const route of [reminders, remindersPost]) {
    expect((await route(request())).status).toBe(401);
    expect(await (await route(request(secret))).json()).toMatchObject({
      googleWallet: { skipped: "loyalty_schedules_disabled" },
    });
  }
  expect(mocks.sync).not.toHaveBeenCalled();
  expect(mocks.reminders).toHaveBeenCalledTimes(2);
  expect(
    mocks.query.mock.calls.filter(
      ([sql, params]) => sql.includes("INSERT INTO") && params?.[0] === "google-wallet",
    ),
  ).toHaveLength(0);
  vi.stubEnv("LOYALTY_SCHEDULES_ENABLED", "true");
  expect(await (await reminders(request(secret))).json()).toMatchObject({
    googleWallet: { synced: 1 },
  });
  expect(mocks.sync).toHaveBeenCalledTimes(1);
});

it("F05.01.17 exposes failed, degraded and stale cron as non-success HTTP status", async () => {
  vi.stubEnv("LOYALTY_SCHEDULES_ENABLED", "true");
  for (const result of [{ error: "GOOGLE_WALLET_SYNC_UNAVAILABLE" }, { degraded: true }]) {
    mocks.sync.mockResolvedValueOnce(result);
    const response = await google(request(secret));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, result });
  }
  mocks.query
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ stale: true }] });
  const stale = await google(request(secret));
  expect(stale.status).toBe(503);
  expect(await stale.json()).toEqual({ ok: false, skipped: "stale_requires_review" });
});
