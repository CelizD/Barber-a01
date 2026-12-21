import { describe, expect, it } from "vitest";
import { pool } from "@/db";
import { withCronJob } from "@/lib/cron/store";
import { randomUUID } from "node:crypto";

describe("F02.09 PostgreSQL job claims", () => {
  it("uses a partial unique index, independent jobs, and explicit stale recovery", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const id = randomUUID();
      await client.query(
        "INSERT INTO cron_job_runs(id,job_key,started_at) VALUES($1,'booking-products',now()-interval '16 minutes')",
        [id],
      );
      const duplicate = await client.query(
        "INSERT INTO cron_job_runs(job_key) VALUES('booking-products') ON CONFLICT DO NOTHING RETURNING id",
      );
      expect(duplicate.rowCount).toBe(0);
      expect(
        (
          await client.query(
            "INSERT INTO cron_job_runs(job_key) VALUES('google-wallet') RETURNING id",
          )
        ).rowCount,
      ).toBe(1);
      await client.query(
        "UPDATE cron_job_runs SET status='ABANDONED',finished_at=now(),error_code='OPERATOR_RECONCILED' WHERE id=$1",
        [id],
      );
      expect(
        (
          await client.query(
            "INSERT INTO cron_job_runs(job_key) VALUES('booking-products') RETURNING id",
          )
        ).rowCount,
      ).toBe(1);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
  it("persists a failed outcome rather than storing arbitrary error payloads", async () => {
    const result = await withCronJob("apple-wallet", async () => ({
      error: "private provider response",
    }));
    expect(result.acquired).toBe(true);
    const row = await pool.query(
      "SELECT status,error_code FROM cron_job_runs WHERE job_key='apple-wallet' ORDER BY started_at DESC LIMIT 1",
    );
    expect(row.rows[0]).toEqual({ status: "FAILED", error_code: "WORKER_FAILED" });
  });
});
