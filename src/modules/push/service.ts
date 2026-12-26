import { formatAppointmentTime } from "@/lib/format";
import * as webpush from "web-push";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import { effectiveTenantPermissions } from "@/lib/security/tenant-permissions";
import { pushSubscriptions, tenants, users, barbers } from "@/db/schema";

export function allowedPushEndpoint(endpoint: string) {
  try {
    const u = new URL(endpoint);
    return (
      u.protocol === "https:" &&
      !u.port &&
      !u.username &&
      !u.password &&
      [
        "fcm.googleapis.com",
        "updates.push.services.mozilla.com",
        "web.push.apple.com",
        "wns2-rr2p.notify.windows.com",
      ].includes(u.hostname)
    );
  } catch {
    return false;
  }
}

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export function getPublicVapidKey(): string | null {
  return (
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || process.env.VAPID_PUBLIC_KEY?.trim() || null
  );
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
  if (!allowedPushEndpoint(params.endpoint)) throw new Error("Proveedor push no permitido");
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
    if (existing.userId && existing.userId !== params.userId)
      throw new Error("Suscripción no disponible");
    const [updated] = await db
      .update(pushSubscriptions)
      .set({
        tenantId: resolvedTenantId,
        userId: params.userId ?? existing.userId,
        clientPhone: params.clientPhone ?? null,
        p256dh: params.p256dh,
        auth: params.auth,
        userAgent: params.userAgent?.slice(0, 240) ?? existing.userAgent,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(pushSubscriptions.id, existing.id),
          params.userId
            ? or(isNull(pushSubscriptions.userId), eq(pushSubscriptions.userId, params.userId))
            : isNull(pushSubscriptions.userId),
        ),
      )
      .returning();
    if (!updated) throw new Error("Suscripción no disponible");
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

export async function removePushSubscription(endpoint: string, actorUserId?: string | null) {
  const [deleted] = await db
    .delete(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.endpoint, endpoint),
        actorUserId === undefined
          ? undefined
          : actorUserId
            ? or(isNull(pushSubscriptions.userId), eq(pushSubscriptions.userId, actorUserId))
            : isNull(pushSubscriptions.userId),
      ),
    )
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
    if (!allowedPushEndpoint(sub.endpoint)) {
      failed++;
      continue;
    }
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
        { timeout: 5000 },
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
  barberId?: string;
  clientName: string;
  serviceName: string;
  barberName: string;
  startsAtIso: string;
  timeZone: string;
}) {
  const rows = await db
    .select({ sub: pushSubscriptions, role: users.role, policy: users.tenantPermissionsJson, userId: users.id })
    .from(pushSubscriptions)
    .innerJoin(users, eq(users.id, pushSubscriptions.userId))
    .where(
      and(
        eq(pushSubscriptions.tenantId, params.tenantId),
        eq(users.tenantId, params.tenantId),
        eq(users.isActive, true),
        inArray(users.role, ["OWNER", "RECEPTIONIST", "BARBER"]),
      ),
    );
  const assigned = params.barberId ? await db.select({ userId: barbers.userId }).from(barbers)
    .where(and(eq(barbers.id, params.barberId), eq(barbers.tenantId, params.tenantId), eq(barbers.isActive, true))).limit(1) : [];
  const subs = rows.filter(row => {
    if (row.role === "OWNER") return true;
    if (row.role === "RECEPTIONIST") return effectiveTenantPermissions("RECEPTIONIST", row.policy).includes("agenda");
    if (row.role === "BARBER") {
      const permissions = effectiveTenantPermissions("BARBER", row.policy);
      return assigned[0]?.userId === row.userId && permissions.includes("agenda") && permissions.includes("push");
    }
    return false;
  }).map(row => row.sub);

  if (subs.length === 0) {
    return { sent: 0, failed: 0, mode: isWebPushConfigured() ? "live" : ("sandbox" as const) };
  }

  const timeLabel = formatAppointmentTime(new Date(params.startsAtIso), params.timeZone);

  return sendPushToSubscriptions(subs, {
    title: "Nueva reserva confirmada",
    body: `Tienes una nueva cita a las ${timeLabel}. Consulta tu agenda.`,
    url: "/dashboard",
    tag: `booking-${params.tenantId}`,
  });
}

// Marketing delivery: only explicit provider throttling is safe to retry.
export async function sendCampaignPush(
  sub: typeof pushSubscriptions.$inferSelect,
  payload: PushPayload,
) {
  if (!allowedPushEndpoint(sub.endpoint)) return "SKIPPED" as const;
  if (!configureVapidIfReady()) return "FAILED" as const;
  try {
    await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify(payload),
      { timeout: 5000, TTL: 3600 },
    );
    return "ACCEPTED" as const;
  } catch (err) {
    const code = err && typeof err === "object" && "statusCode" in err ? Number(err.statusCode) : 0;
    if (code === 404 || code === 410) {
      await db
        .delete(pushSubscriptions)
        .where(and(eq(pushSubscriptions.id, sub.id), eq(pushSubscriptions.endpoint, sub.endpoint)));
      return "SKIPPED" as const;
    }
    if (code === 429) return "RETRY" as const;
    return code === 0 || code === 408 || code >= 500 ? ("UNCERTAIN" as const) : ("FAILED" as const);
  }
}
