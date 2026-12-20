import * as webpush from "web-push";
import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { pushSubscriptions, tenants } from "@/db/schema";

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export function getPublicVapidKey(): string | null {
  return process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || process.env.VAPID_PUBLIC_KEY?.trim() || null;
}

export function isWebPushConfigured(): boolean {
  const pub = getPublicVapidKey();
  const priv = process.env.VAPID_PRIVATE_KEY?.trim();
  return Boolean(pub && priv);
}

function configureVapidIfReady(): boolean {
  const pub = getPublicVapidKey();
  const priv = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!pub || !priv) return false;
  const subject = process.env.VAPID_SUBJECT?.trim() || "mailto:soporte@vorantheus.app";
  webpush.setVapidDetails(subject, pub, priv);
  return true;
}

export async function savePushSubscription(params: {
  tenantId?: string | null;
  tenantSlug?: string | null;
  userId?: string | null;
  clientPhone?: string | null;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
}) {
  let resolvedTenantId = params.tenantId ?? null;
  if (!resolvedTenantId && params.tenantSlug) {
    const [tenant] = await db
      .select({ id: tenants.id })
      .from(tenants)
      .where(and(eq(tenants.slug, params.tenantSlug), eq(tenants.status, "ACTIVE")))
      .limit(1);
    resolvedTenantId = tenant?.id ?? null;
  }

  const [existing] = await db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.endpoint, params.endpoint))
    .limit(1);

  if (existing) {
    const [updated] = await db
      .update(pushSubscriptions)
      .set({
        tenantId: resolvedTenantId ?? existing.tenantId,
        userId: params.userId ?? existing.userId,
        clientPhone: params.clientPhone ?? existing.clientPhone,
        p256dh: params.p256dh,
        auth: params.auth,
        userAgent: params.userAgent?.slice(0, 240) ?? existing.userAgent,
        updatedAt: new Date(),
      })
      .where(eq(pushSubscriptions.id, existing.id))
      .returning();
    return updated;
  }

  const [created] = await db
    .insert(pushSubscriptions)
    .values({
      tenantId: resolvedTenantId,
      userId: params.userId ?? null,
      clientPhone: params.clientPhone ?? null,
      endpoint: params.endpoint,
      p256dh: params.p256dh,
      auth: params.auth,
      userAgent: params.userAgent?.slice(0, 240) ?? null,
    })
    .returning();

  return created;
}

export async function removePushSubscription(endpoint: string) {
  const [deleted] = await db
    .delete(pushSubscriptions)
    .where(eq(pushSubscriptions.endpoint, endpoint))
    .returning({ id: pushSubscriptions.id });
  return Boolean(deleted);
}

export async function sendPushToSubscriptions(
  subs: (typeof pushSubscriptions.$inferSelect)[],
  payload: PushPayload,
): Promise<{ sent: number; failed: number; mode: "live" | "sandbox" }> {
  if (subs.length === 0) {
    return { sent: 0, failed: 0, mode: isWebPushConfigured() ? "live" : "sandbox" };
  }

  if (!configureVapidIfReady()) {
    return { sent: subs.length, failed: 0, mode: "sandbox" };
  }

  let sent = 0;
  let failed = 0;
  const serialized = JSON.stringify(payload);

  for (const sub of subs) {
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh,
            auth: sub.auth,
          },
        },
        serialized,
      );
      sent += 1;
    } catch (err) {
      failed += 1;
      const statusCode =
        err && typeof err === "object" && "statusCode" in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 0;
      // Clean up expired or unsubscribed endpoints automatically
      if (statusCode === 404 || statusCode === 410) {
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
      }
    }
  }

  return { sent, failed, mode: "live" };
}

export async function sendPushToUser(userId: string, payload: PushPayload) {
  const subs = await db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId));
  return sendPushToSubscriptions(subs, payload);
}

export async function notifyTenantStaffOnNewBooking(params: {
  tenantId: string;
  clientName: string;
  serviceName: string;
  barberName: string;
  startsAtIso: string;
}) {
  const subs = await db
    .select()
    .from(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.tenantId, params.tenantId),
        isNotNull(pushSubscriptions.userId),
      ),
    );

  if (subs.length === 0) {
    return { sent: 0, failed: 0, mode: isWebPushConfigured() ? "live" : "sandbox" as const };
  }

  const timeLabel = new Date(params.startsAtIso).toLocaleTimeString("es-MX", {
    hour: "2-digit",
    minute: "2-digit",
  });

  return sendPushToSubscriptions(subs, {
    title: "Nueva reserva confirmada",
    body: `${params.clientName} agendó ${params.serviceName} con ${params.barberName} (${timeLabel}).`,
    url: "/dashboard",
    tag: `booking-${params.tenantId}`,
  });
}
