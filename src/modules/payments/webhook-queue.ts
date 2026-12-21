import { createHash, randomUUID } from "node:crypto";
import { and, eq, or, lte, lt, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { paymentWebhookJobs as jobs } from "@/db/schema";
import { accountForWebhook } from "@/lib/integrations/provider-account-context";
import {
  processAuthenticatedStripe,
  processAuthenticatedMP,
  type StripeEvent,
} from "./webhook-processing";

export const webhookQueueEnabled = () => process.env.PAYMENT_WEBHOOK_QUEUE_ENABLED === "true";
const maxAttempts = 6;
const ref = z.object({
  referenceType: z.string().max(40).optional(),
  referenceId: z.string().max(80).optional(),
});
const stripeSchema = z.object({
  id: z.string().min(1).max(180),
  account: z
    .string()
    .regex(/^acct_[A-Za-z0-9]+$/)
    .max(180)
    .nullable()
    .optional(),
  livemode: z.boolean().optional(),
  type: z.enum([
    "checkout.session.completed",
    "checkout.session.async_payment_succeeded",
    "charge.refunded",
    "refund.created",
    "refund.updated",
  ]),
  data: z.object({
    object: z.object({
      id: z.string().max(180).optional(),
      payment_status: z.string().max(30).optional(),
      payment_intent: z
        .string()
        .max(180)
        .nullable()
        .optional()
        .transform((v) => v ?? undefined),
      amount_total: z.number().int().min(0).max(2147483647).optional(),
      currency: z.string().max(3).optional(),
      metadata: ref.optional(),
    }),
  }),
});
const mpSchema = z.object({ paymentId: z.string().regex(/^\d{1,24}$/) });
type Job = typeof jobs.$inferSelect;
function hash(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
async function enqueue(
  provider: Job["provider"],
  accountId: string | undefined,
  deliveryKey: string,
  eventJson: unknown,
) {
  const a = accountId ? await accountForWebhook(provider, accountId) : null;
  const [r] = await db
    .insert(jobs)
    .values({ provider, providerAccountId: a?.id, tenantId: a?.tenantId, deliveryKey, eventJson })
    .onConflictDoNothing()
    .returning({ id: jobs.id });
  if (r) return r.id;
  const [existing] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(eq(jobs.deliveryKey, deliveryKey));
  if (!existing) throw Error("Inbox unavailable");
  return existing.id;
}
async function claim(id?: string) {
  return db.transaction(async (tx) => {
    // PostgreSQL owns the inbox clock (including sub-millisecond precision and leases).
    const now = sql`clock_timestamp()`;
    // Last attempt crashed; no unbounded retries.
    await tx
      .update(jobs)
      .set({ status: "DEAD", leaseId: null, leaseUntil: null, updatedAt: now, lastHttpStatus: 503 })
      .where(
        and(
          eq(jobs.status, "RUNNING"),
          lte(jobs.leaseUntil, now),
          sql`${jobs.attempts} >= ${maxAttempts}`,
        ),
      );
    const due = and(
      lt(jobs.attempts, maxAttempts),
      or(
        and(eq(jobs.status, "PENDING"), lte(jobs.nextAttemptAt, now)),
        and(eq(jobs.status, "RUNNING"), lte(jobs.leaseUntil, now)),
      ),
    );
    const [r] = await tx
      .select()
      .from(jobs)
      .where(id ? and(eq(jobs.id, id), due) : due)
      .orderBy(jobs.nextAttemptAt)
      .limit(1)
      .for("update", { skipLocked: true });
    if (!r) return null;
    const [claimed] = await tx
      .update(jobs)
      .set({
        status: "RUNNING",
        attempts: r.attempts + 1,
        leaseId: randomUUID(),
        leaseUntil: sql`clock_timestamp() + interval '2 minutes'`,
        updatedAt: now,
      })
      .where(eq(jobs.id, r.id))
      .returning();
    return claimed;
  });
}
function platformModeMatches(event: StripeEvent) {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key || typeof event.livemode !== "boolean") return false;
  const live = key.startsWith("sk_live_") || key.startsWith("rk_live_");
  const test = key.startsWith("sk_test_") || key.startsWith("rk_test_");
  return (live || test) && event.livemode === live;
}
async function execute(job: Job) {
  if (process.env.PAYMENTS_MODE !== "live")
    return NextResponse.json({ error: "Procesamiento externo deshabilitado" }, { status: 503 });
  try {
    if (job.providerAccountId) {
      const a = await accountForWebhook(job.provider, job.providerAccountId);
      if (a.tenantId !== job.tenantId)
        return NextResponse.json({ error: "Cuenta no coincide" }, { status: 422 });
    }
    if (job.provider === "stripe") {
      const event = stripeSchema.parse(job.eventJson);
      if (!job.providerAccountId && !platformModeMatches(event))
        return NextResponse.json({ error: "Entorno Stripe no coincide" }, { status: 422 });
      return await processAuthenticatedStripe(event, job.providerAccountId ?? undefined);
    }
    return await processAuthenticatedMP(
      mpSchema.parse(job.eventJson).paymentId,
      job.providerAccountId ?? undefined,
    );
  } catch {
    return NextResponse.json({ error: "Conciliación pendiente" }, { status: 503 });
  }
}
async function processClaim(job: Job) {
  const response = await execute(job);
  const now = sql`clock_timestamp()`;
  const done = response.ok;
  const permanent = [400, 422].includes(response.status);
  const dead = !done && (permanent || job.attempts >= maxAttempts);
  const delay = Math.min(6 * 3600000, 60000 * 2 ** (job.attempts - 1));
  const [finished] = await db
    .update(jobs)
    .set({
      status: done ? "DONE" : dead ? "DEAD" : "PENDING",
      leaseId: null,
      leaseUntil: null,
      lastHttpStatus: response.status,
      updatedAt: now,
      nextAttemptAt: sql`clock_timestamp() + ${delay} * interval '1 millisecond'`,
    })
    .where(and(eq(jobs.id, job.id), eq(jobs.status, "RUNNING"), eq(jobs.leaseId, job.leaseId!)))
    .returning({ id: jobs.id });
  // If a lease expired while processing, the newer worker owns completion.
  if (!finished) return NextResponse.json({ received: true, queued: true }, { status: 202 });
  return response;
}
async function tryDelivery(id: string) {
  const job = await claim(id);
  if (job) return processClaim(job);
  const [r] = await db.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, id));
  if (r?.status === "DONE") return NextResponse.json({ received: true, duplicate: true });
  if (r?.status === "DEAD")
    return NextResponse.json({ error: "Evento requiere revisión" }, { status: 422 });
  return NextResponse.json({ received: true, queued: true }, { status: 202 });
}
/** These entry points are server-only and called AFTER the route authenticates signatures. */
export async function acceptStripeDelivery(event: StripeEvent, accountId?: string) {
  if (
    !webhookQueueEnabled() ||
    ![
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "charge.refunded",
      "refund.created",
      "refund.updated",
    ].includes(event.type ?? "")
  )
    return processAuthenticatedStripe(event, accountId);
  const parsed = stripeSchema.safeParse(event);
  if (!parsed.success) return NextResponse.json({ error: "Evento inválido" }, { status: 400 });
  if (!accountId && !platformModeMatches(event))
    return NextResponse.json({ error: "Entorno Stripe no coincide" }, { status: 422 });
  try {
    return await tryDelivery(
      await enqueue(
        "stripe",
        accountId,
        hash("stripe", accountId ?? "platform", parsed.data.id),
        parsed.data,
      ),
    );
  } catch {
    return NextResponse.json({ error: "No se confirmó recepción; reintentar" }, { status: 503 });
  }
}
export async function acceptMPDelivery(
  paymentId: string,
  accountId: string | undefined,
  requestId: string,
) {
  if (!webhookQueueEnabled()) return processAuthenticatedMP(paymentId, accountId);
  try {
    // MP can report approval and subsequent refund for the same payment. Dedup only a delivery,
    // not the resource; the current state is always reread from the provider.
    return await tryDelivery(
      await enqueue(
        "mercadopago",
        accountId,
        hash("mp", accountId ?? "platform", paymentId, requestId),
        { paymentId },
      ),
    );
  } catch {
    return NextResponse.json({ error: "No se confirmó recepción; reintentar" }, { status: 503 });
  }
}
export async function runWebhookQueue(limit = 2) {
  if (!webhookQueueEnabled() || process.env.PAYMENTS_MODE !== "live") return { processed: 0 };
  const settled = await Promise.allSettled(
    Array.from({ length: Math.max(1, Math.min(5, limit)) }, async () => {
      const job = await claim();
      if (!job) return null;
      return (await processClaim(job)).status;
    }),
  );
  if (settled.some((r) => r.status === "rejected")) throw new Error("WEBHOOK_QUEUE_BATCH_FAILED");
  const results = settled.map((r) => (r as PromiseFulfilledResult<number | null>).value);
  return {
    processed: results.filter((r) => r !== null).length,
    failed: results.filter((r) => r !== null && r >= 400).length,
  };
}
