import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sync: vi.fn(),
  dispatch: vi.fn(),
  connect: vi.fn(),
  query: vi.fn(),
  release: vi.fn(),
}));
vi.mock("@/db", () => ({ pool: { connect: mocks.connect } }));
vi.mock("@/modules/loyalty/google-wallet", () => ({ runGoogleWalletSync: mocks.sync }));
vi.mock("@/modules/loyalty/campaigns", () => ({ dispatchCampaigns: mocks.dispatch }));

import { GET as google, POST as googlePost } from "@/app/api/cron/google-wallet/route";
import { GET as campaigns, POST as campaignsPost } from "@/app/api/cron/loyalty-campaigns/route";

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
  mocks.dispatch.mockResolvedValue(2);
  mocks.query.mockResolvedValue({ rows: [{ locked: true }] });
  mocks.connect.mockResolvedValue({ query: mocks.query, release: mocks.release });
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
    expect(mocks.connect).not.toHaveBeenCalled();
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
    expect(mocks.release).toHaveBeenCalledOnce();
  });
  it("does not run a second wallet worker when the PostgreSQL lock is held", async () => {
    vi.stubEnv("LOYALTY_SCHEDULES_ENABLED", "true");
    mocks.query.mockResolvedValueOnce({ rows: [{ locked: false }] });
    expect(await (await google(request(secret))).json()).toEqual({
      ok: true,
      skipped: "already_running",
    });
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalledOnce();
  });
});
