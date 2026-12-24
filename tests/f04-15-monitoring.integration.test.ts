import { describe, expect, it } from "vitest";
import { Pool } from "pg";
import { createMetrics, MINUTE_MS } from "@/lib/observability/metrics";
import { readSharedMetrics, writeSharedBuckets } from "@/lib/observability/shared";
import { readContinuity } from "@/lib/observability/continuity";
import { assertLocalMonitorDb } from "@/lib/observability/continuity-probe";

const enabled = process.env.F04_15_MONITORING_INTEGRATION === "true";
describe.skipIf(!enabled)("F04.15 isolated PostgreSQL shared and provider evidence", () => {
  it("merges two independent writers atomically, protects data API and replaces ring slots", async () => {
    assertLocalMonitorDb(process.env.DATABASE_URL);
    if (process.env.F04_15_MONITORING_CONFIRM !== "DISPOSABLE_LOCAL_DATABASE") throw Error("CONFIRM");
    const p = new Pool({connectionString:process.env.DATABASE_URL, max:3});
    const previous = process.env.OBSERVABILITY_SHARED_ENABLED;
    process.env.OBSERVABILITY_SHARED_ENABLED = "true";
    try {
      expect(await readSharedMetrics(p)).toEqual({status:"no_data"});
      const { rows:[clock] } = await p.query("SELECT floor(extract(epoch FROM now())/60)::int AS minute");
      const now = clock.minute*MINUTE_MS;
      const a=createMetrics(), b=createMetrics();
      for (let i=0;i<10;i++) a.record("GET /api/health",200,5,now-1000);
      for (let i=0;i<10;i++) b.record("GET /api/health",503,2500,now-1000);
      const batch=a.takeClosedBuckets(now);
      // A prior-cycle row occupies the same slot. It must be replaced rather than added.
      await p.query(`INSERT INTO public.observability_http_minutes
        (operation,minute,slot,requests,client_errors,server_errors,slow,sum_ms,max_ms,histogram)
        VALUES('GET /api/health',$1::bigint,($1::bigint%10)::smallint,1,0,0,0,5,5,ARRAY[1,0,0,0,0,0,0,0,0,0,0,0]::bigint[])`,[clock.minute-11]);
      await Promise.all([writeSharedBuckets(p,batch), writeSharedBuckets(p,b.takeClosedBuckets(now))]);
      const report = await readSharedMetrics(p);
      expect(report).toMatchObject({status:"partial",totals:{requests:20,serverErrors:10,p50UpperMs:10,p95UpperMs:5000,p99UpperMs:5000}});
      expect(a.takeClosedBuckets(now)).toEqual([]);
      await writeSharedBuckets(p,[{...batch[0],minute:clock.minute-11}]);
      expect(await readSharedMetrics(p)).toMatchObject({totals:{requests:20}});
      for (const role of ["anon","authenticated"]) {
        const {rows:[grants]} = await p.query("SELECT has_table_privilege($1,'public.observability_http_minutes','SELECT') AS can_read,has_table_privilege($1,'public.observability_http_minutes','INSERT') AS can_write",[role]);
        expect(grants).toEqual({can_read:false,can_write:false});
      }
      await expect(p.query("UPDATE public.observability_http_minutes SET operation='private-token'")).rejects.toThrow();
      const {rows:[table]} = await p.query("SELECT relrowsecurity FROM pg_class WHERE oid='public.observability_http_minutes'::regclass");
      expect(table.relrowsecurity).toBe(true);
      const evidence = await readContinuity(p);
      expect(evidence.evidence?.database.clientConnections).toBeGreaterThan(0);
      expect(evidence.evidence?.database.ordinaryCapacity).toBeGreaterThan(0);
      expect(evidence.evidence?.backups.providerAvailability).toBe("UNKNOWN");
      expect(evidence.evidence?.stripe.providerAvailability).toBe("UNKNOWN");
      expect(evidence.evidence?.resend.deliveryVerification).toBe("UNKNOWN");
      expect(JSON.stringify(evidence)).not.toContain("private-token");
    } finally {
      if(previous===undefined)delete process.env.OBSERVABILITY_SHARED_ENABLED;else process.env.OBSERVABILITY_SHARED_ENABLED=previous;
      await p.end();
    }
  });

  it("distinguishes backup history, R2 intent, Stripe events, and email request outcomes without exposing identifiers", async () => {
    assertLocalMonitorDb(process.env.DATABASE_URL);
    if (process.env.F04_15_MONITORING_CONFIRM !== "DISPOSABLE_LOCAL_DATABASE") throw Error("CONFIRM");
    const p = new Pool({connectionString:process.env.DATABASE_URL, max:1});
    const c = await p.connect();
    try {
      await c.query("BEGIN");
      const baseline = (await readContinuity(c)).evidence!;
      const {rows:[tenant]} = await c.query("INSERT INTO public.tenants(slug,name) VALUES('monitoring-private-fixture','private-fixture-name') RETURNING id");
      await c.query(`INSERT INTO public.notification_logs(tenant_id,channel,recipient,template,payload_json,status)
        VALUES($1,'EMAIL','private-fixture@example.invalid','fixture','{"token":"private-fixture-token"}','SENT'),
        ($1,'EMAIL','private-fixture@example.invalid','fixture','{}','SENT_SANDBOX'),
        ($1,'EMAIL','private-fixture@example.invalid','fixture','{}','FAILED')`,[tenant.id]);
      await c.query(`INSERT INTO public.payment_webhook_events(provider,event_id,event_type)
        VALUES('stripe','private-fixture-event','payment_intent.succeeded')`);
      await c.query(`INSERT INTO public.saas_backup_snapshots(label,status,checksum_sha256,archive_bytes,archive_format,finished_at,storage_mode)
        VALUES('private-fixture-backup','COMPLETED',repeat('a',64),1024,'PG_CUSTOM_AES256GCM_V1',now()-interval '1 minute','R2'),
        ('private-fixture-local','COMPLETED',repeat('b',64),2048,'PG_CUSTOM_AES256GCM_V1',now(),'LOCAL'),
        ('private-fixture-failure','FAILED','',null,null,now(),'R2')`);
      await c.query(`INSERT INTO public.cron_job_runs(job_key,started_at) VALUES('support-sla',now()-interval '16 minutes')`);
      const result = await readContinuity(c);
      expect(result.evidence?.resend).toMatchObject({
        requestAccepted24h:baseline.resend.requestAccepted24h+1,
        sandbox24h:baseline.resend.sandbox24h+1, failed24h:baseline.resend.failed24h+1,
        deliveryVerification:"UNKNOWN",
      });
      expect(result.evidence?.stripe.paymentEvents24h).toBe(baseline.stripe.paymentEvents24h+1);
      expect(result.evidence?.backups.recordedR2ArchiveBytes).toBe(String(Number(baseline.backups.recordedR2ArchiveBytes)+1024));
      expect(result.evidence?.backups.r2LatestCompletedAt).not.toBeNull();
      expect(result.evidence?.backups.r2LatestFailedAt).not.toBeNull();
      expect(result.signals).toEqual(expect.arrayContaining([
        expect.objectContaining({code:"EMAIL_REQUEST_FAILED_24H",severity:"WARNING"}),
        expect.objectContaining({code:"CRON_STALE_RUNNING",job:"support-sla",severity:"CRITICAL"}),
      ]));
      expect(JSON.stringify(result)).not.toContain("private-fixture");
      await c.query("ROLLBACK");
      const after = await readContinuity(c);
      expect(after.evidence?.resend).toEqual(baseline.resend);
    } finally {
      await c.query("ROLLBACK").catch(()=>{});
      c.release();
      await p.end();
    }
  });
});
