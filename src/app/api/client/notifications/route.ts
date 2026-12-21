import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import {
  listClientNotifications,
  markClientNotificationsRead,
} from "@/modules/client-portal/service";

const patchSchema = z.object({
  id: z.string().uuid().optional(),
});

export async function GET() {
  const auth = await requireRole(["CLIENT"]);
  if ("error" in auth) return auth.error;

  const notifications = await listClientNotifications(auth.session.sub);
  return NextResponse.json({
    notifications,
    unreadCount: notifications.filter((n) => !n.isRead).length,
  });
}

export async function PATCH(request: Request) {
  const auth = await requireRole(["CLIENT"]);
  if ("error" in auth) return auth.error;

  const body = await request.json().catch(() => ({}));
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Parámetros inválidos" }, { status: 400 });
  }

  await markClientNotificationsRead(auth.session.sub, parsed.data.id);
  return NextResponse.json({ ok: true });
}
