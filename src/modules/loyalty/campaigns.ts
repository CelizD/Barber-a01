import { safeEmailSubject } from "@/lib/integrations/email-safety";
import { sql, eq, desc } from "drizzle-orm";
import { z } from "zod";
import { SignJWT, jwtVerify } from "jose";
import { db } from "@/db";
import { pushSubscriptions } from "@/db/schema";
import { getJwtSecretString } from "@/lib/auth/jwt";
import { isWebPushConfigured, sendCampaignPush, allowedPushEndpoint } from "@/modules/push/service";
import { withCronJob } from "@/lib/cron/store";
import { GrowthError } from "./growth";
export const segmentSchema = z.enum([
  "ALL",
  "INACTIVE",
  "VIP",
  "EXPIRING",
  "BIRTHDAY",
  "RECOVERY",
  "NEW",
  "NEAR_REWARD",
]);
export const channelSchema = z.enum(["EMAIL", "PUSH"]);
export const campaignSchema = z.object({
  requestId: z.string().uuid(),
  channel: channelSchema,
  segment: segmentSchema,
  title: z.string().trim().min(2).max(100),
  body: z.string().trim().min(2).max(500),
  sendAfter: z.string().datetime().nullable(),
});
type Channel = z.infer<typeof channelSchema>;
export const previewSchema = campaignSchema.pick({ channel: true, segment: true, sendAfter: true });
function scheduleDate(value: string | null) {
  const date = value ? new Date(value) : new Date();
  if (
    !Number.isFinite(date.getTime()) ||
    date.getTime() > Date.now() + 30 * 86400000 ||
    date.getTime() < Date.now() - 60000
  )
    throw new GrowthError("Fecha fuera del periodo permitido");
  return date.toISOString();
}
export async function previewCampaign(tenantId: string, input: z.infer<typeof previewSchema>) {
  const v = previewSchema.parse(input);
  const at = scheduleDate(v.sendAfter);
  const r = await db.execute(
    sql`SELECT count(DISTINCT user_id)::int AS count FROM public.loyalty_campaign_audience(${tenantId}::uuid,${v.segment},${v.channel},${at}::timestamptz)`,
  );
  return { count: Number(r.rows[0].count), at };
}
export async function campaignOverview(tenantId: string) {
  const [referral, clients, campaigns, segments] = await Promise.all([
    db.execute(
      sql`SELECT discount_percent,(SELECT count(*)::int FROM public.loyalty_referrals WHERE tenant_id=${tenantId}::uuid) AS claimed,(SELECT count(*)::int FROM public.loyalty_referrals WHERE tenant_id=${tenantId}::uuid AND rewarded_at IS NOT NULL) AS rewarded FROM public.loyalty_referral_settings WHERE tenant_id=${tenantId}::uuid`,
    ),
    db.execute(
      sql`SELECT client_id AS id,full_name AS name FROM public.loyalty_verified_members WHERE tenant_id=${tenantId}::uuid ORDER BY full_name,client_id LIMIT 200`,
    ),
    db.execute(
      sql`SELECT j.id,j.title,j.channel,j.mode,j.segment,j.send_after AS "sendAfter",j.cancelled_at AS "cancelledAt",count(d.id)::int AS recipients,count(d.id) FILTER(WHERE d.status='ACCEPTED')::int AS accepted,count(d.id) FILTER(WHERE d.status='SANDBOX')::int AS sandbox,count(d.id) FILTER(WHERE d.status='PENDING')::int AS pending,count(d.id) FILTER(WHERE d.status='FAILED')::int AS failed,count(d.id) FILTER(WHERE d.status='UNCERTAIN')::int AS uncertain,count(d.id) FILTER(WHERE d.status='DISPATCHING')::int AS dispatching,count(d.id) FILTER(WHERE d.status='PENDING' AND d.attempts>0)::int AS retrying,count(d.id) FILTER(WHERE d.status='SKIPPED')::int AS skipped FROM public.loyalty_campaign_jobs j LEFT JOIN public.loyalty_campaign_deliveries d ON (d.tenant_id,d.campaign_id)=(j.tenant_id,j.id) WHERE j.tenant_id=${tenantId}::uuid GROUP BY j.id ORDER BY j.created_at DESC LIMIT 120`,
    ),
    Promise.all(
      segmentSchema.options.flatMap((segment) =>
        (["EMAIL", "PUSH"] as const).map(async (channel) => ({
          segment,
          channel,
          count: Number(
            (
              await db.execute(
                sql`SELECT count(DISTINCT m.user_id) AS n FROM public.loyalty_campaign_audience(${tenantId}::uuid,${segment},${channel},now()) m`,
              )
            ).rows[0].n,
          ),
        })),
      ),
    ),
  ]);
  return {
    referral: referral.rows[0] ?? { discount_percent: 0, claimed: 0, rewarded: 0 },
    clients: clients.rows,
    campaigns: campaigns.rows,
    segments,
    mode: process.env.LOYALTY_CAMPAIGNS_MODE === "live" ? "live" : "sandbox",
  };
}
export async function queueCampaign(
  tenantId: string,
  actor: string,
  input: z.infer<typeof campaignSchema>,
) {
  const v = campaignSchema.parse(input);
  const sendAfter = v.sendAfter ? new Date(v.sendAfter) : new Date();
  const scheduleKind = v.sendAfter ? "SCHEDULED" : "IMMEDIATE";
  const mode = process.env.LOYALTY_CAMPAIGNS_MODE === "live" ? "live" : "sandbox";
  return db.transaction(async (tx) => {
    const t = await tx.execute(
      sql`SELECT id FROM public.tenants WHERE id=${tenantId}::uuid AND status='ACTIVE' FOR UPDATE`,
    );
    if (!t.rows.length) throw new GrowthError("Barbería no disponible");
    const owner = await tx.execute(
      sql`SELECT id FROM public.users WHERE id=${actor}::uuid AND tenant_id=${tenantId}::uuid AND role='OWNER' AND is_active`,
    );
    if (!owner.rows.length) throw new GrowthError("Permisos insuficientes");
    const feature = await tx.execute(
      sql`SELECT public.loyalty_feature_enabled(${tenantId}::uuid,'loyalty_campaigns') AS allowed`,
    );
    if (feature.rows[0]?.allowed !== true)
      throw new GrowthError("Campañas no disponibles en tu plan");
    const prior = await tx.execute(
      sql`SELECT id,channel,segment,title,body,send_after,request_schedule_kind FROM public.loyalty_campaign_jobs WHERE tenant_id=${tenantId}::uuid AND request_id=${v.requestId}::uuid`,
    );
    if (prior.rows.length) {
      const p = prior.rows[0];
      if (
        p.channel !== v.channel ||
        p.segment !== v.segment ||
        p.title !== v.title ||
        p.body !== v.body ||
        (p.request_schedule_kind !== null && p.request_schedule_kind !== scheduleKind) ||
        (v.sendAfter && new Date(String(p.send_after)).toISOString() !== sendAfter.toISOString())
      )
        throw new GrowthError("Solicitud ya utilizada");
      return { id: p.id };
    }
    if (
      sendAfter.getTime() > Date.now() + 30 * 86400000 ||
      sendAfter.getTime() < Date.now() - 60000
    )
      throw new GrowthError("Fecha fuera del periodo permitido");
    // Isolate simulation from live quotas. A cancellation releases quota only before any attempt.
    const conflict = await tx.execute(
      sql`SELECT 1 FROM public.loyalty_campaign_jobs WHERE tenant_id=${tenantId}::uuid AND channel=${v.channel} AND mode=${mode} AND (cancelled_at IS NULL OR EXISTS(SELECT 1 FROM public.loyalty_campaign_deliveries d WHERE d.tenant_id=loyalty_campaign_jobs.tenant_id AND d.campaign_id=loyalty_campaign_jobs.id AND d.attempts>0)) AND send_after BETWEEN ${sendAfter.toISOString()}::timestamptz-interval '24 hours' AND ${sendAfter.toISOString()}::timestamptz+interval '24 hours'`,
    );
    if (conflict.rows.length)
      throw new GrowthError("Ya existe una campaña de este canal en ese periodo");
    const j = await tx.execute(
      sql`INSERT INTO public.loyalty_campaign_jobs(tenant_id,request_id,actor_user_id,channel,mode,segment,title,body,send_after,request_schedule_kind) VALUES(${tenantId}::uuid,${v.requestId}::uuid,${actor}::uuid,${v.channel},${mode},${v.segment},${v.title},${v.body},${sendAfter.toISOString()}::timestamptz,${scheduleKind}) RETURNING id`,
    );
    const id = String(j.rows[0].id);
    const audience =
      await tx.execute(sql`INSERT INTO public.loyalty_campaign_deliveries(tenant_id,campaign_id,client_id,user_id,email)
   SELECT DISTINCT ON (m.user_id) m.tenant_id,${id}::uuid,m.client_id,m.user_id,m.email FROM public.loyalty_campaign_audience(${tenantId}::uuid,${v.segment},${v.channel},${sendAfter.toISOString()}::timestamptz) m ORDER BY m.user_id,m.client_id LIMIT 51 RETURNING id`);
    if (audience.rows.length > 50 || !audience.rows.length)
      throw new GrowthError("Selecciona un segmento con 1 a 50 destinatarios autorizados");
    await tx.execute(
      sql`INSERT INTO public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id) VALUES(${tenantId}::uuid,${actor}::uuid,'LOYALTY_CAMPAIGN_QUEUED','loyalty_campaign',${id})`,
    );
    return { id };
  });
}
export async function cancelCampaign(tenantId: string, actor: string, id: string) {
  await db.transaction(async (tx) => {
    // Serialize quota release with scheduling; lock parent before delivery rows.
    await tx.execute(sql`SELECT id FROM public.tenants WHERE id=${tenantId}::uuid FOR UPDATE`);
    const owner = await tx.execute(
      sql`SELECT id FROM public.users WHERE id=${actor}::uuid AND tenant_id=${tenantId}::uuid AND role='OWNER' AND is_active`,
    );
    if (!owner.rows.length) throw new GrowthError("Permisos insuficientes");
    const r = await tx.execute(
      sql`UPDATE public.loyalty_campaign_jobs SET cancelled_at=now() WHERE tenant_id=${tenantId}::uuid AND id=${id}::uuid AND cancelled_at IS NULL RETURNING id`,
    );
    if (!r.rows.length) throw new GrowthError("Campaña no disponible");
    await tx.execute(
      sql`UPDATE public.loyalty_campaign_deliveries SET status='SKIPPED',finished_at=now() WHERE tenant_id=${tenantId}::uuid AND campaign_id=${id}::uuid AND status='PENDING'`,
    );
    await tx.execute(
      sql`INSERT INTO public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id) VALUES(${tenantId}::uuid,${actor}::uuid,'LOYALTY_CAMPAIGN_CANCELLED','loyalty_campaign',${id})`,
    );
  });
}
const key = () => new TextEncoder().encode(getJwtSecretString());
export async function unsubscribeToken(
  tenantId: string,
  clientId: string,
  userId: string,
  expiration: number | string = "365d",
) {
  return new SignJWT({ tenantId, clientId, userId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("barbertheus-loyalty")
    .setAudience("email-unsubscribe")
    .setExpirationTime(expiration)
    .sign(key());
}
export async function unsubscribeEmail(token: string) {
  const p = (
    await jwtVerify(token, key(), {
      issuer: "barbertheus-loyalty",
      audience: "email-unsubscribe",
      algorithms: ["HS256"],
    })
  ).payload;
  const v = z
    .object({ tenantId: z.string().uuid(), clientId: z.string().uuid(), userId: z.string().uuid() })
    .parse(p);
  await db.execute(
    sql`UPDATE public.loyalty_enrollments e SET email_opt_in=false FROM public.clients c WHERE (e.tenant_id,e.client_id)=(c.tenant_id,c.id) AND e.tenant_id=${v.tenantId}::uuid AND e.client_id=${v.clientId}::uuid AND c.user_id=${v.userId}::uuid`,
  );
}
type Delivery = {
  id: string;
  tenant_id: string;
  client_id: string;
  user_id: string;
  email: string;
  channel: Channel;
  mode: "sandbox" | "live";
  title: string;
  body: string;
  shop_name: string;
  send_after: string | Date;
};
export type DeliveryOutcome = "ACCEPTED" | "FAILED" | "UNCERTAIN" | "SKIPPED" | "RETRY" | "SANDBOX";
async function send(d: Delivery): Promise<DeliveryOutcome> {
  if (d.mode === "sandbox") return "SANDBOX";
  if (process.env.LOYALTY_CAMPAIGNS_MODE !== "live") return "SKIPPED";
  if (d.channel === "EMAIL") {
    if (
      process.env.NOTIFICATIONS_MODE !== "live" ||
      !process.env.RESEND_API_KEY ||
      !process.env.RESEND_FROM_EMAIL ||
      !process.env.APP_URL
    )
      return "FAILED";
    const base = new URL(process.env.APP_URL);
    if (base.protocol !== "https:") return "FAILED";
    const link = new URL("/api/client/loyalty/unsubscribe", base);
    link.searchParams.set(
      "token",
      await unsubscribeToken(
        d.tenant_id,
        d.client_id,
        d.user_id,
        Math.floor(new Date(d.send_after).getTime() / 1000) + 365 * 86400,
      ),
    );
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: "Bearer " + process.env.RESEND_API_KEY,
        "Content-Type": "application/json",
        "Idempotency-Key": "bt-loyalty-" + d.id,
      },
      body: JSON.stringify({
        from: process.env.RESEND_FROM_EMAIL,
        to: [d.email],
        subject: safeEmailSubject(d.title),
        text: d.shop_name + "\n\n" + d.body + "\n\nDejar de recibir promociones: " + link.href,
      }),
    });
    return res.ok
      ? "ACCEPTED"
      : res.status === 429
        ? "RETRY"
        : res.status >= 500 || res.status === 408
          ? "UNCERTAIN"
          : "FAILED";
  }
  if (!isWebPushConfigured()) return "FAILED";
  const subs = (
    await db
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, d.user_id))
      .orderBy(desc(pushSubscriptions.updatedAt))
      .limit(10)
  ).filter((s) => allowedPushEndpoint(s.endpoint));
  if (!subs.length) return "SKIPPED";
  return sendCampaignPush(subs[0], {
    title: d.title,
    body: d.body,
    url: "/dashboard/client",
    tag: "loyalty-" + d.id,
  });
}
export async function dispatchCampaigns(
  limit = 5,
  transport: (d: Delivery) => Promise<DeliveryOutcome> = send,
) {
  const lock = await withCronJob("loyalty-campaigns", () => dispatchLocked(limit, transport));
  return lock.acquired ? lock.result.processed : 0;
}
async function dispatchLocked(limit: number, transport: (d: Delivery) => Promise<DeliveryOutcome>) {
  // A sandbox run must not claim, expire, or otherwise alter live deliveries.
  const allowLive = process.env.LOYALTY_CAMPAIGNS_MODE === "live";
  // A crash after claiming is ambiguous; never automatically resend.
  const stale = await db.execute(
    sql`UPDATE public.loyalty_campaign_deliveries d SET status='UNCERTAIN',finished_at=now(),last_error='AMBIGUOUS' FROM public.loyalty_campaign_jobs j WHERE (j.tenant_id,j.id)=(d.tenant_id,d.campaign_id) AND (j.mode='sandbox' OR ${allowLive}) AND d.status='DISPATCHING' AND d.claimed_at<now()-interval '15 minutes'`,
  );
  await db.execute(
    sql`UPDATE public.loyalty_campaign_deliveries d SET status='SKIPPED',finished_at=now(),last_error='EXPIRED' FROM public.loyalty_campaign_jobs j WHERE (j.tenant_id,j.id)=(d.tenant_id,d.campaign_id) AND (j.mode='sandbox' OR ${allowLive}) AND d.status='PENDING' AND j.send_after<now()-interval '24 hours'`,
  );
  let processed = 0;
  let failed = stale.rowCount ?? 0;
  for (let i = 0; i < Math.min(Math.max(limit, 1), 20); i++) {
    const claimed = await db.execute(
      sql`WITH next AS (SELECT d.id FROM public.loyalty_campaign_deliveries d JOIN public.loyalty_campaign_jobs j ON (j.tenant_id,j.id)=(d.tenant_id,d.campaign_id) JOIN public.tenants t ON t.id=j.tenant_id LEFT JOIN pg_timezone_names z ON z.name=t.timezone WHERE d.status='PENDING' AND (j.mode='sandbox' OR ${allowLive}) AND d.attempts<3 AND d.next_attempt_at<=now() AND j.cancelled_at IS NULL AND j.send_after<=now() AND (j.mode='sandbox' OR ((now() AT TIME ZONE COALESCE(z.name,'UTC'))::time >= time '09:00' AND (now() AT TIME ZONE COALESCE(z.name,'UTC'))::time < time '20:00')) ORDER BY j.send_after,d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED) UPDATE public.loyalty_campaign_deliveries d SET status='DISPATCHING',claimed_at=now(),attempts=d.attempts+1 FROM next WHERE d.id=next.id RETURNING d.id,d.attempts`,
    );
    if (!claimed.rows.length) break;
    const id = String(claimed.rows[0].id);
    let status: DeliveryOutcome = "SKIPPED";
    try {
      const result =
        await db.execute(sql`SELECT d.id,d.tenant_id,d.client_id,d.user_id,d.email,j.channel,j.mode,j.title,j.body,j.send_after,m.shop_name FROM public.loyalty_campaign_deliveries d JOIN public.loyalty_campaign_jobs j ON (j.tenant_id,j.id)=(d.tenant_id,d.campaign_id) JOIN LATERAL public.loyalty_campaign_audience(j.tenant_id,j.segment,j.channel,now()) m ON (m.tenant_id,m.client_id,m.user_id,m.email)=(d.tenant_id,d.client_id,d.user_id,d.email) WHERE d.id=${id}::uuid AND j.cancelled_at IS NULL AND public.loyalty_feature_enabled(j.tenant_id,'loyalty_campaigns')
   AND NOT EXISTS(SELECT 1 FROM public.loyalty_campaign_deliveries prev JOIN public.loyalty_campaign_jobs pj ON pj.id=prev.campaign_id AND pj.tenant_id=prev.tenant_id WHERE prev.id<>d.id AND prev.tenant_id=d.tenant_id AND prev.user_id=d.user_id AND pj.channel=j.channel AND pj.mode=j.mode AND prev.status IN ('ACCEPTED','SANDBOX','UNCERTAIN') AND prev.finished_at>=now()-interval '24 hours')`);
      if (result.rows.length) {
        const d = result.rows[0] as Delivery;
        status =
          d.mode === "sandbox"
            ? "SANDBOX"
            : process.env.LOYALTY_CAMPAIGNS_MODE === "live"
              ? await transport(d)
              : "SKIPPED";
      }
    } catch {
      status = "UNCERTAIN";
    }
    const attempts = Number(claimed.rows[0].attempts);
    if (status === "RETRY" && attempts < 3) {
      await db.transaction(async (tx) => {
        // A concurrent cancellation locks the same job before touching pending deliveries.
        // Either cancellation happens first, or it sees the requeued delivery and skips it.
        const job = await tx.execute(
          sql`SELECT j.cancelled_at FROM public.loyalty_campaign_jobs j JOIN public.loyalty_campaign_deliveries d ON (j.tenant_id,j.id)=(d.tenant_id,d.campaign_id) WHERE d.id=${id}::uuid FOR UPDATE OF j`,
        );
        if (!job.rows.length) return;
        const cancelled = job.rows[0].cancelled_at !== null;
        await tx.execute(
          sql`UPDATE public.loyalty_campaign_deliveries SET status=${cancelled ? "SKIPPED" : "PENDING"},next_attempt_at=now()+make_interval(mins=>${5 * 2 ** (attempts - 1)}),last_error='RATE_LIMIT',finished_at=CASE WHEN ${cancelled} THEN now() ELSE NULL END WHERE id=${id}::uuid AND status='DISPATCHING'`,
        );
      });
    } else {
      if (status === "RETRY" || status === "FAILED" || status === "UNCERTAIN") failed++;
      await db.execute(
        sql`UPDATE public.loyalty_campaign_deliveries SET status=${status === "RETRY" ? "FAILED" : status},finished_at=now(),last_error=${status === "RETRY" ? "RATE_LIMIT" : status === "UNCERTAIN" ? "AMBIGUOUS" : status === "FAILED" ? "PROVIDER_FAILURE" : null} WHERE id=${id}::uuid AND status='DISPATCHING'`,
      );
    }
    processed++;
  }
  return { processed, failed };
}
