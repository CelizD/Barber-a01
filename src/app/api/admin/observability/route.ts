import { NextResponse } from "next/server";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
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

export async function GET() {
  const auth = await requireStaffPermission("infrastructure:read");
  if ("error" in auth) return auth.error;

  const t0 = Date.now();
  await db.execute(sql`SELECT 1`);
  const dbLatencyMs = Date.now() - t0;

  const [events, webhooks, lockouts, sessions, subs, cronRuns] = await Promise.all([
    db.select().from(saasSystemEvents).orderBy(desc(saasSystemEvents.createdAt)).limit(60),
    db
      .select()
      .from(paymentWebhookEvents)
      .orderBy(desc(paymentWebhookEvents.processedAt))
      .limit(30),
    db.select().from(authLoginAttempts),
    db.select().from(userSessions),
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
  ]);

  const now = Date.now();
  const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
  const activeLockouts = lockouts.filter((l) => l.lockedUntil && l.lockedUntil.getTime() > now);
  const activeSessions = sessions.filter((s) => !s.revokedAt && s.expiresAt.getTime() > now);

  const churnRisks = subs
    .filter((s) => {
      if (s.tenantStatus === "SUSPENDED" || s.subStatus === "PAST_DUE") return true;
      if (s.subStatus === "TRIALING" && s.trialEndsAt) {
        return s.trialEndsAt.getTime() - now <= threeDaysMs;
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
      openAlertsCount: events.filter((e) => e.status === "OPEN").length,
      webhooksProcessedCount: webhooks.length,
      activeLockoutsCount: activeLockouts.length,
      activeSessionsCount: activeSessions.length,
      churnRiskCount: churnRisks.length,
    },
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
  });
}

export async function POST(request: Request) {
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

export async function PATCH(request: Request) {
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
