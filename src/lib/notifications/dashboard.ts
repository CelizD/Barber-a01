import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import type { SessionPayload } from "@/lib/auth/jwt";
import { getEmployeePermissions } from "@/lib/auth/tenant-permissions";
import { resolveActiveBarberId } from "@/lib/auth/barber-scope";
import { hasStaffPermission, resolveStaffRole } from "@/lib/security/staff-permissions";

export type NotificationChannel = "general" | "support";
export type DashboardEvent = { id: string; category: "BOOKING" | "SUPPORT" | "SECURITY"; kind: string; urgent: boolean; isRead: boolean; createdAt: string };
export type DashboardNotificationSnapshot = { scope: string; events: DashboardEvent[]; unreadCount: number; urgentCount: number };

export async function dashboardNotificationScope(session: SessionPayload, channel: NotificationChannel): Promise<SQL | null> {
  if (session.impersonatedByAdminId || session.impersonatedByAdminJti) return null;
  if (channel === "support") {
    if (session.role === "OWNER" && session.tenantId)
      return sql`e.category='SUPPORT' AND e.kind='SUPPORT_FOR_OWNER' AND e.tenant_id=${session.tenantId}::uuid`;
    if (session.role === "SUPER_ADMIN") {
      const result = await db.execute(sql`SELECT staff_role FROM public.users WHERE id=${session.sub}::uuid AND is_active AND role='SUPER_ADMIN'`);
      const role = resolveStaffRole(result.rows[0]?.staff_role as string | null);
      if (role && hasStaffPermission(role, "support:read")) return sql`e.category='SUPPORT' AND e.kind IN ('SUPPORT_FOR_STAFF','SUPPORT_SLA_BREACHED')`;
    }
    return null;
  }
  const security = sql`e.category='SECURITY' AND e.recipient_user_id=${session.sub}::uuid`;
  let bookings: SQL = sql`false`;
  if (session.role === "OWNER" && session.tenantId)
    bookings = sql`e.tenant_id=${session.tenantId}::uuid`;
  if (session.role === "RECEPTIONIST" && session.tenantId && (await getEmployeePermissions(session)).includes("agenda"))
    bookings = sql`e.tenant_id=${session.tenantId}::uuid`;
  if (session.role === "BARBER" && session.tenantId && (await getEmployeePermissions(session)).includes("agenda")) {
    const barber = await resolveActiveBarberId(session);
    if (barber) bookings = sql`e.tenant_id=${session.tenantId}::uuid AND (e.barber_id=${barber}::uuid OR e.previous_barber_id=${barber}::uuid)`;
  }
  if (session.role === "CLIENT")
    bookings = sql`e.recipient_user_id=${session.sub}::uuid AND EXISTS (
      SELECT 1 FROM public.clients c JOIN public.tenants t ON t.id=c.tenant_id
      WHERE c.id=e.client_id AND c.tenant_id=e.tenant_id AND c.user_id=${session.sub}::uuid AND t.status='ACTIVE')`;
  return sql`(${security}) OR (e.category='BOOKING' AND (${bookings}))`;
}

// A single statement gives consistent counts and page. No fragile timestamp
// watermark: unread receipts persist through out-of-order commits and reloads.
export async function listDashboardNotifications(session: SessionPayload, scope: SQL) {
  const result = await db.execute(sql`
    WITH eligible AS MATERIALIZED (
      SELECT e.id,e.category,e.kind,e.urgent,e.created_at,(r.event_id IS NOT NULL) AS is_read
      FROM public.dashboard_events e
      LEFT JOIN public.dashboard_event_reads r ON r.event_id=e.id AND r.user_id=${session.sub}::uuid
      WHERE ${scope}
    ), counts AS (
      SELECT count(*) FILTER (WHERE NOT is_read)::int AS unread_count,
        count(*) FILTER (WHERE NOT is_read AND urgent)::int AS urgent_count FROM eligible
    ), page AS (
      SELECT * FROM eligible ORDER BY is_read ASC,created_at DESC,id DESC LIMIT 40
    )
    SELECT counts.unread_count,counts.urgent_count,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'category',category,'kind',kind,'urgent',urgent,'isRead',is_read,'createdAt',created_at)
        ORDER BY is_read ASC,created_at DESC,id DESC) FROM page),'[]'::jsonb) AS events FROM counts
  `);
  const row = result.rows[0];
  return { events: row.events as DashboardEvent[], unreadCount: Number(row.unread_count), urgentCount: Number(row.urgent_count) };
}

export async function markDashboardNotificationsRead(session: SessionPayload, scope: SQL, ids: string[]) {
  await db.execute(sql`
    INSERT INTO public.dashboard_event_reads(event_id,user_id)
    SELECT e.id,${session.sub}::uuid FROM public.dashboard_events e
    WHERE e.id IN (${sql.join(ids.map(id=>sql`${id}::uuid`), sql`,`)}) AND (${scope})
    ON CONFLICT (event_id,user_id) DO NOTHING
  `);
}
