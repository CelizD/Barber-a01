import { spawnSync } from "node:child_process";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { demoSeedTarget, requireDemoSeedDatabase } from "../scripts/demo-seed-safety";

const fixture = {
  NODE_ENV: "test" as const,
  DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:5432/barber_seed_test_local",
  DEMO_SEED_CONFIRM: "DISPOSABLE_LOCAL_DATABASE",
  NOTIFICATIONS_MODE: "sandbox",
  PAYMENTS_MODE: "sandbox",
};
describe("F03.07.01 demo seed safety", () => {
  it.each([
    "postgresql://fixture:fixture@localhost:5432/vorantheus_barber",
    "postgres://fixture:fixture@[::1]:5432/barber_release_test_abc",
    "postgresql://fixture:fixture@127.0.0.1:5432/barber_perf_example",
    "postgresql://fixture:fixture@127.0.0.1:5432/barber_billing_test_example",
    fixture.DATABASE_URL,
  ])("allows an explicitly confirmed disposable local database", (DATABASE_URL) => {
    expect(demoSeedTarget({ ...fixture, DATABASE_URL })).toBe(new URL(DATABASE_URL).pathname.slice(1));
  });
  it.each([
    { NODE_ENV: "production" },
    { NODE_ENV: " Production " },
    { VERCEL: "1" },
    { VERCEL_ENV: "production" },
    { VERCEL_ENV: "preview" },
    { VERCEL_TARGET_ENV: "staging" },
    { DEMO_SEED_CONFIRM: undefined },
    { PAYMENTS_MODE: "live" },
    { NOTIFICATIONS_MODE: "live" },
    { PAYMENTS_MODE: undefined },
    { NOTIFICATIONS_MODE: undefined },
  ])("blocks unsafe execution contexts: %j", (change) => {
    expect(() => demoSeedTarget({ ...fixture, ...change })).toThrow(/^DEMO_SEED_/);
  });
  it.each([
    undefined,
    "",
    "invalid",
    "postgresql://fixture:fixture@remote.invalid:5432/vorantheus_barber",
    "postgresql://fixture:fixture@127.0.0.1:5432/postgres",
    "postgresql://fixture:fixture@127.0.0.1:5432/barber_seed_test_local?host=remote.invalid",
    "postgresql://fixture:fixture@127.0.0.1:5432/barber_seed_test_local?dbname=postgres",
    "postgresql://fixture:fixture@127.0.0.1:5432/barber_seed_test_local#fragment",
    "postgresql://fixture:fixture@127.0.0.1/barber_seed_test_local",
    "postgresql://127.0.0.1:5432/barber_seed_test_local",
    "postgresql://fixture:fixture@127.0.0.1:5432/barber_seed_test_local?options=-csearch_path=unsafe",
    "https://fixture:fixture@127.0.0.1:5432/barber_seed_test_local",
  ])("rejects unsafe or ambiguous destinations", (DATABASE_URL) => {
    expect(() => demoSeedTarget({ ...fixture, DATABASE_URL })).toThrow("DEMO_SEED_LOCAL_DATABASE_REQUIRED");
  });
  it("does not query the database if the static guard rejects", async () => {
    const query = vi.fn();
    const pool = { query } as unknown as Pick<Pool, "query">;
    await expect(requireDemoSeedDatabase(pool, { ...fixture, NODE_ENV: "production" }))
      .rejects.toThrow("DEMO_SEED_DEPLOYMENT_FORBIDDEN");
    expect(query).not.toHaveBeenCalled();
  });
  it.each([
    { name: "postgres", has_other_tenants: false, error: "DEMO_SEED_DATABASE_MISMATCH" },
    { name: "barber_seed_test_local", has_other_tenants: true, error: "DEMO_SEED_NON_FIXTURE_TENANTS" },
  ])("fails before writes when the observed database is unsafe", async ({ error, ...row }) => {
    const query = vi.fn().mockResolvedValue({ rows: [row] });
    const pool = { query } as unknown as Pick<Pool, "query">;
    await expect(requireDemoSeedDatabase(pool, fixture)).rejects.toThrow(error);
    expect(query).toHaveBeenCalledTimes(1);
  });
  it("allows the matching fixture-only database after a read-only check", async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [{ name: "barber_seed_test_local", has_other_tenants: false }],
    });
    await expect(requireDemoSeedDatabase({ query } as unknown as Pick<Pool, "query">, fixture))
      .resolves.toBeUndefined();
    expect(query).toHaveBeenCalledWith(expect.stringContaining("current_database()"), ["vorantheus-club", "obsidian-cuts"]);
  });
  it.each(["seed", "seed-phase2", "seed-phase3", "seed-phase4", "seed-memberships"])(
    "protects direct invocation of %s without opt-in",
    (script) => {
      const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/" + script + ".ts"], {
        env: {
          ...process.env,
          ...fixture,
          DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:1/barber_seed_test_denied",
          DEMO_SEED_CONFIRM: "",
          VERCEL: "",
          VERCEL_ENV: "",
          VERCEL_TARGET_ENV: "",
        },
        encoding: "utf8",
        timeout: 15000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("DEMO_SEED_CONFIRM_REQUIRED");
    },
  );
});
