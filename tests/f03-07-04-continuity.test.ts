import { describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { evaluateContinuity, readContinuity } from "@/lib/observability/continuity";
import {
  assertLocalMonitorDb,
  localHealthUrl,
  probeLocalHealth,
} from "@/lib/observability/continuity-probe";
import { pool } from "@/db";

const empty = {
  critical_events: 0,
  dead_webhooks: 0,
  overdue_webhooks: 0,
  expired_leases: 0,
  uncertain_refunds: 0,
  pending_reviews: 0,
  ambiguous_billing: 0,
  stale_backup: 0,
  stale_restore: 0,
  stuck_backup: 0,
  failed_backup: 0,
};
const now = "2026-12-22T00:00:00.000Z";
describe("F03.07.04 continuity evaluation", () => {
  it("matches the four declared repository schedules to existing GET routes", () => {
    const config = JSON.parse(readFileSync("vercel.json", "utf8"));
    const schedules = Object.values(config.schedules) as {
      path: string;
      schedule: string;
      requestMethod: string;
      timezone: string;
    }[];
    expect(schedules.map((s) => s.path).sort()).toEqual([
      "/api/cron/google-wallet",
      "/api/cron/loyalty-campaigns",
      "/api/cron/memberships-renew",
      "/api/cron/reminders",
    ]);
    for (const schedule of schedules) {
      const file = "src/app" + schedule.path + "/route.ts";
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, "utf8")).toMatch(/export const GET|export async function GET/);
      expect(schedule.requestMethod).toBe("GET");
      expect(schedule.timezone).toBe("UTC");
    }
    expect(schedules.map((s) => s.schedule).sort()).toEqual([
      "0 14 * * *",
      "0 6 * * *",
      "0,30 * * * *",
      "15,45 * * * *",
    ]);
  });
  it("distinguishes missing evidence, optional jobs and critical conditions", () => {
    expect(evaluateContinuity(empty, [], now).status).toBe("REVIEW");
    expect(evaluateContinuity(empty, [], now).signals).toHaveLength(4);
    const report = evaluateContinuity(
      { ...empty, dead_webhooks: 3, stale_restore: 1 },
      [
        { job_key: "payment-readiness", status: "RUNNING", age_minutes: 16 },
        { job_key: "google-wallet", status: "SUCCEEDED", age_minutes: 46 },
        { job_key: "reminders", status: "SKIPPED", age_minutes: 2 },
      ],
      now,
    );
    expect(report.status).toBe("CRITICAL");
    expect(report.signals).toEqual(
      expect.arrayContaining([
        { code: "WEBHOOK_DEAD", severity: "CRITICAL", count: 3 },
        { code: "CRON_STALE_RUNNING", severity: "CRITICAL", count: 1, job: "payment-readiness" },
        { code: "CRON_OVERDUE", severity: "WARNING", count: 1, job: "google-wallet" },
      ]),
    );
  });
  it("does not report green when backup or financial evidence is ambiguous", () => {
    const runs = (
      ["reminders", "memberships-renew", "google-wallet", "loyalty-campaigns"] as const
    ).map((job_key) => ({ job_key, status: "SUCCEEDED", age_minutes: 1 }));
    expect(evaluateContinuity(empty, runs, now).status).toBe("OK");
    const report = evaluateContinuity(
      {
        ...empty,
        uncertain_refunds: 1,
        ambiguous_billing: 1,
        stale_backup: 1,
        stale_restore: 1,
        stuck_backup: 1,
        failed_backup: 1,
        pending_reviews: 1,
        expired_leases: 1,
      },
      runs,
      now,
    );
    expect(report.status).toBe("CRITICAL");
    expect(report.signals.map((s) => s.code)).toEqual(
      expect.arrayContaining([
        "REFUND_AMBIGUOUS",
        "BILLING_AMBIGUOUS",
        "BACKUP_EVIDENCE_OVERDUE",
        "RESTORE_EVIDENCE_OVERDUE",
        "BACKUP_STUCK",
        "BACKUP_LATEST_FAILED",
        "PAYMENT_REVIEW_PENDING",
        "WEBHOOK_LEASE_EXPIRED",
      ]),
    );
  });
  it("blocks non-loopback and ambiguous targets before requests", async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const raw of [
      "https://example.invalid/api/health",
      "http://127.0.0.1/api/health?secret=1",
      "http://127.0.0.1@remote.invalid/api/health",
      "http://127.0.0.1/api/cron/reminders",
    ]) {
      expect(() => localHealthUrl(raw)).toThrow();
      await expect(probeLocalHealth(raw, fetcher)).rejects.toThrow();
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(() => assertLocalMonitorDb("postgresql://127.0.0.1/production")).toThrow();
    expect(() =>
      assertLocalMonitorDb("postgresql://127.0.0.1/barber_continuity_test_fixture?host=evil"),
    ).toThrow();
    expect(() =>
      assertLocalMonitorDb("postgresql://127.0.0.1/barber_continuity_test_fixture"),
    ).not.toThrow();
  });
  it("detects application interruption, 503, redirects, and recovery over real local HTTP", async () => {
    let status = 200,
      valid = true;
    const server = createServer((_req, res) => {
      res.statusCode = status;
      if (status === 302) res.setHeader("Location", "/api/health");
      res.end(
        valid
          ? JSON.stringify({ service: "vorantheus-barber", status: "ok", db: "connected" })
          : "not the health endpoint",
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("fixture");
    const url = "http://127.0.0.1:" + address.port + "/api/health";
    try {
      expect(await probeLocalHealth(url)).toBe("UP");
      status = 503;
      expect(await probeLocalHealth(url)).toBe("DOWN");
      status = 302;
      expect(await probeLocalHealth(url)).toBe("DOWN");
      status = 200;
      valid = false;
      expect(await probeLocalHealth(url)).toBe("DOWN");
      valid = true;
      expect(await probeLocalHealth(url)).toBe("UP");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    expect(await probeLocalHealth(url)).toBe("DOWN");
  });
  it("reads persisted failure signals and observes recovery without mutating data", async () => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const before = await readContinuity(c);
      await c.query(`INSERT INTO public.payment_webhook_jobs(provider,delivery_key,event_json,status,attempts) VALUES('stripe',repeat('a',64),'{"private":"fixture-secret"}','DEAD',6)
       ON CONFLICT (delivery_key) DO NOTHING`);
      await c.query(
        `INSERT INTO public.payment_webhook_jobs(provider,delivery_key,event_json,status,next_attempt_at) VALUES('stripe',repeat('b',64),'{}','PENDING',now()-interval '6 minutes') ON CONFLICT (delivery_key) DO NOTHING`,
      );
      await c.query(
        `INSERT INTO public.saas_system_events(category,severity,source,message,status) VALUES('API_ERROR','CRITICAL','fixture','fixture-private-message','OPEN')`,
      );
      await c.query(
        "INSERT INTO public.cron_job_runs(job_key,started_at) VALUES('booking-products',now()-interval '16 minutes') ON CONFLICT DO NOTHING",
      );
      await c.query(
        "INSERT INTO public.payment_webhook_jobs(provider,delivery_key,event_json,status,attempts,lease_id,lease_until) VALUES('stripe',repeat('c',64),'{}','RUNNING',1,gen_random_uuid(),now()-interval '1 minute') ON CONFLICT DO NOTHING",
      );
      await c.query(
        "INSERT INTO public.saas_backup_snapshots(label,status,checksum_sha256,created_at,finished_at) VALUES('fixture','FAILED','',now(),now())",
      );
      const report = await readContinuity(c);
      expect(report.status).toBe("CRITICAL");
      const codes = report.signals.map((s) => s.code);
      expect(codes).toEqual(
        expect.arrayContaining([
          "WEBHOOK_DEAD",
          "WEBHOOK_OVERDUE",
          "CRITICAL_EVENTS_OPEN",
          "CRON_STALE_RUNNING",
          "WEBHOOK_LEASE_EXPIRED",
          "BACKUP_LATEST_FAILED",
        ]),
      );
      expect(JSON.stringify(report)).not.toContain("fixture-secret");
      expect(JSON.stringify(report)).not.toContain("fixture-private-message");
      expect(
        (
          await c.query(
            "SELECT status FROM public.payment_webhook_jobs WHERE delivery_key=repeat('a',64)",
          )
        ).rows[0].status,
      ).toBe("DEAD");
      await c.query("ROLLBACK");
      const restored = await readContinuity(c);
      expect(restored.signals).toEqual(before.signals);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});
