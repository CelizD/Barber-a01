import { afterAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { pushSubscriptions, tenants, users } from "@/db/schema";
import manifest from "@/app/manifest";
import {
  notifyTenantStaffOnNewBooking,
  removePushSubscription,
  savePushSubscription,
  sendPushToUser,
} from "@/modules/push/service";

const createdEndpoints: string[] = [];

describe("Module 18: Installable PWA & Web Push", () => {
  afterAll(async () => {
    if (createdEndpoints.length > 0) {
      await db
        .delete(pushSubscriptions)
        .where(inArray(pushSubscriptions.endpoint, createdEndpoints));
    }
  });

  it("exposes a valid standalone Web App Manifest with 192px and 512px PNG icons", () => {
    const m = manifest();
    expect(m.display).toBe("standalone");
    expect(m.theme_color).toBe("#c9a45c");
    expect(m.background_color).toBe("#09090b");
    const sizes = (m.icons ?? []).map((i) => i.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
  });

  it("saves, updates idempotently, dispatches push alerts, and removes subscriptions", async () => {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    const [owner] = await db
      .select()
      .from(users)
      .where(and(eq(users.tenantId, tenant.id), eq(users.role, "OWNER")))
      .limit(1);

    const endpoint = `https://fcm.googleapis.com/fcm/send/test-${Date.now()}`;
    createdEndpoints.push(endpoint);

    const sub1 = await savePushSubscription({
      tenantId: tenant.id,
      userId: owner.id,
      endpoint,
      p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
      auth: "tBHItJI5svbpez7KI4CCXg",
      userAgent: "Vitest PWA Runner",
    });

    // Idempotent upsert on same endpoint
    const sub2 = await savePushSubscription({
      tenantId: tenant.id,
      userId: owner.id,
      endpoint,
      p256dh: sub1.p256dh,
      auth: sub1.auth,
      userAgent: "Vitest PWA Runner v2",
    });
    expect(sub2.id).toBe(sub1.id);

    const userPush = await sendPushToUser(owner.id, {
      title: "Prueba Push",
      body: "Mensaje de prueba",
      url: "/dashboard/owner",
    });
    expect(userPush.sent).toBeGreaterThanOrEqual(1);

    const bookingPush = await notifyTenantStaffOnNewBooking({
      tenantId: tenant.id,
      clientName: "Cliente Push Test",
      serviceName: "Corte Clásico",
      barberName: "Mateo",
      startsAtIso: new Date().toISOString(), timeZone: "America/Mexico_City",
    });
    expect(bookingPush.sent).toBeGreaterThanOrEqual(1);

    const removed = await removePushSubscription(endpoint);
    expect(removed).toBe(true);
  });
});
