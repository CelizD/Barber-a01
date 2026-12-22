import { NextResponse } from "next/server";
import { z } from "zod";
import { sessionScopeKey } from "@/lib/auth/jwt";
import { requireRole } from "@/lib/auth/session";
import {
  listClientNotifications,
  markClientNotificationsRead,
  countUnreadClientNotifications,
} from "@/modules/client-portal/service";

const patchSchema = z.object({ ids:z.array(z.string().uuid()).min(1).max(60), scope:z.string().max(256) }).strict();

export async function GET() {
  const auth = await requireRole(["CLIENT"]);
  if ("error" in auth) return auth.error;

  const [notifications,unreadCount] = await Promise.all([listClientNotifications(auth.session.sub),countUnreadClientNotifications(auth.session.sub)]);
  return NextResponse.json({
    notifications,
    scope:sessionScopeKey(auth.session), unreadCount,
  },{headers:{"Cache-Control":"private, no-store"}});
}

export async function PATCH(request: Request) {
  const auth = await requireRole(["CLIENT"]);
  if ("error" in auth) return auth.error;

  const body = await request.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Parámetros inválidos" }, { status: 400 });
  }

  if(parsed.data.scope!==sessionScopeKey(auth.session))return NextResponse.json({error:"La sesión cambió"},{status:403});
  await markClientNotificationsRead(auth.session.sub, [...new Set(parsed.data.ids)]);
  return NextResponse.json({ ok: true },{headers:{"Cache-Control":"private, no-store"}});
}
