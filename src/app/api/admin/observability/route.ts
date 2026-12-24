import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { and, desc, eq, gt, isNull, notLike, sql } from "drizzle-orm";
import { getRuntimeSnapshot } from "@/lib/observability/runtime";
import { probeDatabase } from "@/lib/observability/health";
import { z } from "zod";
import { db, pool } from "@/db";
import { readSharedMetrics } from "@/lib/observability/shared";
import { readContinuity } from "@/lib/observability/continuity";
import { latestCronRuns } from "@/lib/cron/store";
import {
  authLoginAttempts,
  paymentWebhookEvents,
  saasSubscriptions,
  saasSystemEvents,
  tenants,
  userSessions,
} from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { WALLET_ISSUE_RATE_PREFIX } from "@/lib/auth/rate-limit";
import { sessionScopeKey } from "@/lib/auth/jwt";

const patchSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(["OPEN", "ACKNOWLEDGED", "RESOLVED"]),
});

const postSchema = z.object({
  category: z.enum(["API_ERROR", "WEBHOOK", "CRON", "SECURITY_ALERT", "AUTH_FAILURE"]),
  severity: z.enum(["INFO", "WARNING", "ERROR", "CRITICAL"]).default("INFO"),
  source: z.string().min(2).max(120),
  message: z.string().min(3).max(1000),
});

async function handleGET() {
  const auth = await requireStaffPermission("infrastructure:read");
  if ("error" in auth) return auth.error;

  const dbLatencyMs = await probeDatabase();
  const now = new Date();
  const [events, webhooks, lockouts, sessions, subs, cronRuns, alertCount, webhookCount, continuity, shared] = await Promise.all([
    db.select({
      id: saasSystemEvents.id, category: saasSystemEvents.category, severity: saasSystemEvents.severity,
      source: saasSystemEvents.source, message: saasSystemEvents.message, status: saasSystemEvents.status,
      createdAt: saasSystemEvents.createdAt,
    }).from(saasSystemEvents).orderBy(desc(saasSystemEvents.createdAt)).limit(60),
    db
      .select({ id: paymentWebhookEvents.id, provider: paymentWebhookEvents.provider,
        eventType: paymentWebhookEvents.eventType, eventId: paymentWebhookEvents.eventId,
        processedAt: paymentWebhookEvents.processedAt })
      .from(paymentWebhookEvents)
      .orderBy(desc(paymentWebhookEvents.processedAt))
      .limit(30),
    db.select({ count: sql<number>`count(*)::int` }).from(authLoginAttempts).where(and(gt(authLoginAttempts.lockedUntil, now), notLike(authLoginAttempts.identifier, WALLET_ISSUE_RATE_PREFIX + "%"))),
    db.select({ count: sql<number>`count(*)::int` }).from(userSessions).where(and(isNull(userSessions.revokedAt), gt(userSessions.expiresAt, now))),
    db
      .select({
        tenantId: tenants.id,
        tenantName: tenants.name,
        tenantStatus: tenants.status,
        subStatus: saasSubscriptions.status,
        trialEndsAt: saasSubscriptions.trialEndsAt,
        currentPeriodEnd: saasSubscriptions.currentPeriodEnd,
      })
      .from(saasSubscriptions)
      .innerJoin(tenants, eq(saasSubscriptions.tenantId, tenants.id)),
    latestCronRuns(),
    db.select({ count: sql<number>`count(*)::int` }).from(saasSystemEvents).where(eq(saasSystemEvents.status, "OPEN")),
    db.select({ count: sql<number>`count(*)::int` }).from(paymentWebhookEvents),
    readContinuity(pool).catch(() => null),
    readSharedMetrics(pool),
  ]);

  const threeDaysMs = 3 * 24 * 60 * 60 * 1000;

  const churnRisks = subs
    .filter((s) => {
      if (s.tenantStatus === "SUSPENDED" || s.subStatus === "PAST_DUE") return true;
      if (s.subStatus === "TRIALING" && s.trialEndsAt) {
        return s.trialEndsAt.getTime() - now.getTime() <= threeDaysMs;
      }
      return false;
    })
    .map((s) => ({
      tenantId: s.tenantId,
      tenantName: s.tenantName,
      reason:
        s.tenantStatus === "SUSPENDED"
          ? "Cuenta suspendida"
          : s.subStatus === "PAST_DUE"
            ? "Pago vencido (PAST_DUE)"
            : "Prueba gratuita vence en ≤3 días",
      deadline: (s.trialEndsAt ?? s.currentPeriodEnd).toISOString(),
    }));

  return NextResponse.json({
    metrics: {
      dbLatencyMs,
      openAlertsCount: alertCount[0]?.count ?? 0,
      webhooksProcessedCount: webhookCount[0]?.count ?? 0,
      activeLockoutsCount: lockouts[0]?.count ?? 0,
      activeSessionsCount: sessions[0]?.count ?? 0,
      churnRiskCount: churnRisks.length,
    },
    scope: sessionScopeKey(auth.session),
    runtime: getRuntimeSnapshot(),
    continuity,
    shared,
    churnRisks,
    cronRuns,
    recentWebhooks: webhooks.slice(0, 10).map((w) => ({
      id: w.id,
      provider: w.provider,
      eventType: w.eventType,
      eventId: w.eventId,
      processedAt: w.processedAt.toISOString(),
    })),
    events: events.map((e) => ({
      ...e,
      createdAt: e.createdAt.toISOString(),
    })),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

async function handlePOST(request: Request) {
  const auth = await requireStaffPermission("maintenance:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Evento inválido" }, { status: 400 });
  }

  const [created] = await db
    .insert(saasSystemEvents)
    .values({
      category: parsed.data.category,
      severity: parsed.data.severity,
      source: parsed.data.source.trim(),
      message: parsed.data.message.trim(),
    })
    .returning();

  return NextResponse.json({ ok: true, event: created }, { status: 201 });
}

async function handlePATCH(request: Request) {
  const auth = await requireStaffPermission("maintenance:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Actualización inválida" }, { status: 400 });
  }

  await db
    .update(saasSystemEvents)
    .set({ status: parsed.data.status })
    .where(eq(saasSystemEvents.id, parsed.data.id));

  return NextResponse.json({ ok: true });
}

export const GET = observeRoute("GET /api/admin/observability", handleGET);

export const POST = observeRoute("POST /api/admin/observability", handlePOST);

export const PATCH = observeRoute("PATCH /api/admin/observability", handlePATCH);
