import { sql } from "drizzle-orm";
import { db } from "@/db";

export interface TenantLocationRow {
  tenantId: string;
  latitude: number | null;
  longitude: number | null;
  googleMapsUrl: string | null;
}

export interface ClientNotificationItem {
  id: string;
  tenantId: string | null;
  tenantName: string | null;
  tenantSlug: string | null;
  title: string;
  body: string;
  category: string;
  actionUrl: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface FollowedShopItem {
  tenantId: string;
  slug: string;
  name: string;
  tagline: string | null;
  address: string | null;
  phone: string | null;
  followedAt: string;
  activePromosCount: number;
}

let ensuredTables = false;

export async function ensureClientEcosystemTables(): Promise<void> {
  if (ensuredTables) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS client_shop_follows (
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, tenant_id)
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS client_notifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tenant_id uuid REFERENCES tenants(id) ON DELETE CASCADE,
      title varchar(180) NOT NULL,
      body text NOT NULL,
      category varchar(32) NOT NULL DEFAULT 'OFFER',
      action_url text,
      is_read boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS tenant_locations (
      tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
      latitude double precision,
      longitude double precision,
      google_maps_url text,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  ensuredTables = true;
}

export async function listFollowedTenantIds(userId: string): Promise<string[]> {
  await ensureClientEcosystemTables();
  const res = await db.execute(sql`
    SELECT tenant_id FROM client_shop_follows WHERE user_id = ${userId}::uuid
  `);
  return ((res.rows ?? []) as { tenant_id: string }[]).map((r) => String(r.tenant_id));
}

export async function listFollowedShops(userId: string): Promise<FollowedShopItem[]> {
  await ensureClientEcosystemTables();
  const res = await db.execute(sql`
    SELECT
      f.tenant_id,
      t.slug,
      t.name,
      t.tagline,
      t.address,
      t.phone,
      f.created_at,
      (
        SELECT count(*)::int
        FROM off_peak_promotions p
        WHERE p.tenant_id = t.id AND p.is_active = true
      ) AS active_promos_count
    FROM client_shop_follows f
    INNER JOIN tenants t ON t.id = f.tenant_id
    WHERE f.user_id = ${userId}::uuid AND t.status = 'ACTIVE'
    ORDER BY f.created_at DESC
  `);
  return ((res.rows ?? []) as Record<string, unknown>[]).map((r) => ({
    tenantId: String(r.tenant_id),
    slug: String(r.slug),
    name: String(r.name),
    tagline: r.tagline ? String(r.tagline) : null,
    address: r.address ? String(r.address) : null,
    phone: r.phone ? String(r.phone) : null,
    followedAt: new Date(String(r.created_at)).toISOString(),
    activePromosCount: Number(r.active_promos_count ?? 0),
  }));
}

export async function followShop(userId: string, tenantId: string): Promise<void> {
  await ensureClientEcosystemTables();
  await db.execute(sql`
    INSERT INTO client_shop_follows (user_id, tenant_id)
    VALUES (${userId}::uuid, ${tenantId}::uuid)
    ON CONFLICT (user_id, tenant_id) DO NOTHING
  `);
}

export async function unfollowShop(userId: string, tenantId: string): Promise<void> {
  await ensureClientEcosystemTables();
  await db.execute(sql`
    DELETE FROM client_shop_follows
    WHERE user_id = ${userId}::uuid AND tenant_id = ${tenantId}::uuid
  `);
}

export async function createClientNotification(params: {
  userId: string;
  tenantId?: string | null;
  title: string;
  body: string;
  category?: "OFFER" | "BOOKING" | "CAMPAIGN" | "SYSTEM";
  actionUrl?: string | null;
}): Promise<void> {
  await ensureClientEcosystemTables();
  await db.execute(sql`
    INSERT INTO client_notifications (user_id, tenant_id, title, body, category, action_url)
    VALUES (
      ${params.userId}::uuid,
      ${params.tenantId ?? null}::uuid,
      ${params.title.slice(0, 180)},
      ${params.body},
      ${params.category ?? "OFFER"},
      ${params.actionUrl ?? null}
    )
  `);
}

export async function notifyShopFollowers(params: {
  tenantId: string;
  title: string;
  body: string;
  category?: "OFFER" | "CAMPAIGN";
  actionUrl?: string | null;
}): Promise<number> {
  await ensureClientEcosystemTables();
  const res = await db.execute(sql`
    INSERT INTO client_notifications (user_id, tenant_id, title, body, category, action_url)
    SELECT f.user_id, ${params.tenantId}::uuid, ${params.title.slice(0, 180)}, ${params.body}, ${params.category ?? "OFFER"}, ${params.actionUrl ?? null}
    FROM client_shop_follows f
    WHERE f.tenant_id = ${params.tenantId}::uuid
    RETURNING id
  `);
  return (res.rows ?? []).length;
}

export async function listClientNotifications(userId: string): Promise<ClientNotificationItem[]> {
  await ensureClientEcosystemTables();
  const res = await db.execute(sql`
    SELECT
      n.id,
      n.tenant_id,
      t.name AS tenant_name,
      t.slug AS tenant_slug,
      n.title,
      n.body,
      n.category,
      n.action_url,
      n.is_read,
      n.created_at
    FROM client_notifications n
    LEFT JOIN tenants t ON t.id = n.tenant_id
    WHERE n.user_id = ${userId}::uuid
    ORDER BY n.created_at DESC
    LIMIT 60
  `);
  return ((res.rows ?? []) as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    tenantId: r.tenant_id ? String(r.tenant_id) : null,
    tenantName: r.tenant_name ? String(r.tenant_name) : null,
    tenantSlug: r.tenant_slug ? String(r.tenant_slug) : null,
    title: String(r.title),
    body: String(r.body),
    category: String(r.category),
    actionUrl: r.action_url ? String(r.action_url) : null,
    isRead: Boolean(r.is_read),
    createdAt: new Date(String(r.created_at)).toISOString(),
  }));
}

export async function markClientNotificationsRead(
  userId: string,
  notificationId?: string,
): Promise<void> {
  await ensureClientEcosystemTables();
  if (notificationId) {
    await db.execute(sql`
      UPDATE client_notifications
      SET is_read = true
      WHERE id = ${notificationId}::uuid AND user_id = ${userId}::uuid
    `);
  } else {
    await db.execute(sql`
      UPDATE client_notifications
      SET is_read = true
      WHERE user_id = ${userId}::uuid AND is_read = false
    `);
  }
}

export async function listAllTenantLocations(): Promise<Map<string, TenantLocationRow>> {
  const map = new Map<string, TenantLocationRow>();
  try {
    await ensureClientEcosystemTables();
    const res = await db.execute(sql`
      SELECT tenant_id, latitude, longitude, google_maps_url
      FROM tenant_locations
    `);
    for (const r of (res.rows ?? []) as Record<string, unknown>[]) {
      const tenantId = String(r.tenant_id);
      map.set(tenantId, {
        tenantId,
        latitude: r.latitude !== null && r.latitude !== undefined ? Number(r.latitude) : null,
        longitude: r.longitude !== null && r.longitude !== undefined ? Number(r.longitude) : null,
        googleMapsUrl: r.google_maps_url ? String(r.google_maps_url) : null,
      });
    }
  } catch {
    // Graceful fallback
  }
  return map;
}

export async function getTenantLocation(tenantId: string): Promise<TenantLocationRow> {
  try {
    await ensureClientEcosystemTables();
    const res = await db.execute(sql`
      SELECT tenant_id, latitude, longitude, google_maps_url
      FROM tenant_locations
      WHERE tenant_id = ${tenantId}::uuid
      LIMIT 1
    `);
    const row = (res.rows ?? [])[0] as Record<string, unknown> | undefined;
    if (row) {
      return {
        tenantId,
        latitude: row.latitude !== null && row.latitude !== undefined ? Number(row.latitude) : null,
        longitude: row.longitude !== null && row.longitude !== undefined ? Number(row.longitude) : null,
        googleMapsUrl: row.google_maps_url ? String(row.google_maps_url) : null,
      };
    }
  } catch {
    // Graceful fallback
  }
  return { tenantId, latitude: null, longitude: null, googleMapsUrl: null };
}

export async function saveTenantLocation(params: {
  tenantId: string;
  latitude: number | null;
  longitude: number | null;
  googleMapsUrl: string | null;
}): Promise<TenantLocationRow> {
  await ensureClientEcosystemTables();
  await db.execute(sql`
    INSERT INTO tenant_locations (tenant_id, latitude, longitude, google_maps_url, updated_at)
    VALUES (
      ${params.tenantId}::uuid,
      ${params.latitude},
      ${params.longitude},
      ${params.googleMapsUrl},
      now()
    )
    ON CONFLICT (tenant_id) DO UPDATE SET
      latitude = EXCLUDED.latitude,
      longitude = EXCLUDED.longitude,
      google_maps_url = EXCLUDED.google_maps_url,
      updated_at = now()
  `);
  return {
    tenantId: params.tenantId,
    latitude: params.latitude,
    longitude: params.longitude,
    googleMapsUrl: params.googleMapsUrl,
  };
}
