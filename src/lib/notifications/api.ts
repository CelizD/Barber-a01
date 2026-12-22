import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth/session";
import { sessionScopeKey } from "@/lib/auth/jwt";
import { dashboardNotificationScope, listDashboardNotifications, markDashboardNotificationsRead } from "@/lib/notifications/dashboard";

const reply = (body: object, status=200) => NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const channelSchema = z.enum(["general","support"]);
export async function getNotifications(request: Request, staff: boolean) {
  const session = await getSession();
  if (!session) return reply({error:"Sesión vencida"},401);
  if ((session.role === "SUPER_ADMIN") !== staff) return reply({error:"Sin permisos"},403);
  const channel = channelSchema.safeParse(new URL(request.url).searchParams.get("channel") ?? "general");
  if (!channel.success) return reply({error:"Canal inválido"},400);
  const scope = await dashboardNotificationScope(session,channel.data);
  if (!scope) return reply({error:"Sin permisos"},403);
  return reply({scope:sessionScopeKey(session),...await listDashboardNotifications(session,scope)});
}
export async function patchNotifications(request:Request, staff: boolean) {
  const session = await getSession();
  if (!session) return reply({error:"Sesión vencida"},401);
  if ((session.role === "SUPER_ADMIN") !== staff) return reply({error:"Sin permisos"},403);
  const parsed = z.object({channel:channelSchema,ids:z.array(z.string().uuid()).min(1).max(40),scope:z.string().max(256)}).strict()
    .safeParse(await request.json().catch(()=>null));
  if (!parsed.success) return reply({error:"Datos inválidos"},400);
  if (parsed.data.scope !== sessionScopeKey(session)) return reply({error:"La sesión cambió"},403);
  const scope = await dashboardNotificationScope(session,parsed.data.channel);
  if (!scope) return reply({error:"Sin permisos"},403);
  await markDashboardNotificationsRead(session,scope,[...new Set(parsed.data.ids)]);
  return reply({ok:true});
}
