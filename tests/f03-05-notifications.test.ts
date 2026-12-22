import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { appointments, auditLogs, barbers, clients, saasSupportTickets, saasTicketMessages, services, tenants, users } from "@/db/schema";
import type { SessionPayload } from "@/lib/auth/jwt";
import { sessionScopeKey } from "@/lib/auth/jwt";
import { GET, PATCH } from "@/app/api/dashboard/notifications/route";
import { GET as staffGet } from "@/app/api/admin/notifications/route";
import { evaluateHostRoutePolicy } from "@/lib/security/hosts";
import { GET as clientGet, PATCH as clientPatch } from "@/app/api/client/notifications/route";
import { dashboardNotificationScope, listDashboardNotifications } from "@/lib/notifications/dashboard";

const auth = vi.hoisted(() => ({session:null as SessionPayload|null}));
vi.mock("@/lib/auth/session",()=>({getSession:async()=>auth.session,requireRole:async()=>auth.session?.role==="CLIENT"?{session:auth.session}:{error:new Response(null,{status:403})}}));
const tenantIds:string[]=[], userIds:string[]=[], appointmentIds:string[]=[];
async function tenant(){
  const [t]=await db.insert(tenants).values({name:"F03.05 QA",slug:"live-"+randomUUID()}).returning();
  tenantIds.push(t.id);return t.id;
}
async function user(role:SessionPayload["role"],tenantId:string|null,staffRole?:"SUPPORT"|"BILLING"){
  const [u]=await db.insert(users).values({email:randomUUID()+"@example.invalid",fullName:"Live QA",passwordHash:"unused fixture",role,tenantId,staffRole}).returning();
  userIds.push(u.id);
  return {sub:u.id,email:u.email,fullName:u.fullName,role,tenantId,twoFactorVerified:true} satisfies SessionPayload;
}
async function fixture(){
  const t=await tenant(), owner=await user("OWNER",t), client=await user("CLIENT",null), employee=await user("BARBER",t), other=await user("BARBER",t);
  const [b,b2]=await db.insert(barbers).values([{tenantId:t,userId:employee.sub,displayName:"Assigned"},{tenantId:t,userId:other.sub,displayName:"Other"}]).returning();
  const [c]=await db.insert(clients).values({tenantId:t,userId:client.sub,fullName:"Private client",phone:randomUUID().slice(0,12)}).returning();
  const [s]=await db.insert(services).values({tenantId:t,name:"QA",priceCents:100}).returning();
  const [a]=await db.insert(appointments).values({tenantId:t,barberId:b.id,clientId:c.id,serviceId:s.id,startsAt:new Date("2037-01-01T18:00:00Z"),endsAt:new Date("2037-01-01T19:00:00Z"),priceCents:100,manageToken:randomUUID(),reviewToken:randomUUID()}).returning();
  appointmentIds.push(a.id);return {t,owner,client,employee,other,b,b2,c,a};
}
async function snapshot(a:SessionPayload,channel:"general"|"support"="general"){
  const scope=await dashboardNotificationScope(a,channel);expect(scope).not.toBeNull();
  return listDashboardNotifications(a,scope!);
}
const req=(channel="general")=>new Request("https://example.invalid/api/dashboard/notifications?channel="+channel);
const patch=(body:unknown)=>new Request("https://example.invalid/api/dashboard/notifications",{method:"PATCH",body:JSON.stringify(body)});
async function security(u:SessionPayload,count=1){
  await db.insert(auditLogs).values(Array.from({length:count},()=>({actorUserId:u.sub,tenantId:u.tenantId,entityType:"user",entityId:u.sub,action:"AUTH_PROOF_REJECTED",metadataJson:{secret:"NEVER_SEND_THIS"}})));
}
afterAll(async()=>{
  if(appointmentIds.length)await db.delete(appointments).where(inArray(appointments.id,appointmentIds));
  if(userIds.length)await db.delete(auditLogs).where(inArray(auditLogs.actorUserId,userIds));
  if(tenantIds.length)await db.delete(tenants).where(inArray(tenants.id,tenantIds));
  if(userIds.length)await db.delete(users).where(inArray(users.id,userIds));
});
describe("F03.05 durable, isolated notification feeds",()=>{
  it("captures changes once, scopes to tenant, assigned barber and linked client, excludes no-op and rolled-back writes",async()=>{
    const f=await fixture(), foreign=await user("OWNER",await tenant()), stranger=await user("CLIENT",null);
    expect((await snapshot(f.owner)).events.map(e=>e.kind)).toEqual(["BOOKING_CREATED"]);
    expect((await snapshot(f.employee)).unreadCount).toBe(1);
    expect((await snapshot(f.other)).unreadCount).toBe(0);
    expect((await snapshot(f.client)).unreadCount).toBe(1);
    expect((await snapshot(foreign)).unreadCount).toBe(0);
    expect((await snapshot(stranger)).unreadCount).toBe(0);
    await db.update(appointments).set({notes:"private",status:"CONFIRMED"}).where(eq(appointments.id,f.a.id));
    await expect(db.transaction(async tx=>{await tx.update(appointments).set({status:"CANCELLED"}).where(eq(appointments.id,f.a.id));throw Error("rollback");})).rejects.toThrow("rollback");
    expect((await snapshot(f.owner)).unreadCount).toBe(1);
    await db.update(appointments).set({barberId:f.b2.id}).where(eq(appointments.id,f.a.id));
    expect((await snapshot(f.employee)).unreadCount).toBe(2);
    expect((await snapshot(f.other)).unreadCount).toBe(1);
    await db.update(appointments).set({status:"CANCELLED"}).where(eq(appointments.id,f.a.id));
    expect((await snapshot(f.client)).events.map(e=>e.kind)).toEqual(["BOOKING_CANCELLED","BOOKING_RESCHEDULED","BOOKING_CREATED"]);
    await db.update(clients).set({userId:stranger.sub}).where(eq(clients.id,f.c.id));
    expect((await snapshot(f.client)).unreadCount).toBe(0);
    expect((await snapshot(stranger)).unreadCount).toBe(0);
  });
  it("retains backlog, validates exact receipts, isolates users and handles duplicate concurrent acknowledgements",async()=>{
    const a=await user("OWNER",await tenant()), b=await user("OWNER",a.tenantId);
    await security(a,45);await security(b);
    auth.session=a;
    const response=await GET(req()), data=await response.json();
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(data.unreadCount).toBe(45);expect(data.urgentCount).toBe(45);expect(data.events).toHaveLength(40);
    expect(JSON.stringify(data)).not.toContain("NEVER_SEND_THIS");
    const ids=data.events.map((e:{id:string})=>e.id);
    const foreign=(await snapshot(b)).events[0].id;
    expect((await PATCH(patch({channel:"general",ids:[],scope:sessionScopeKey(a)}))).status).toBe(400);
    expect((await PATCH(patch({channel:"general",ids,scope:sessionScopeKey(b)}))).status).toBe(403);
    expect((await PATCH(patch({channel:"general",ids:[foreign],scope:sessionScopeKey(a)}))).status).toBe(200);
    expect((await snapshot(b)).unreadCount).toBe(1);
    await security(a);
    const body={channel:"general",ids,scope:sessionScopeKey(a)};
    expect((await Promise.all([PATCH(patch(body)),PATCH(patch(body))])).map(r=>r.status)).toEqual([200,200]);
    expect((await snapshot(a)).unreadCount).toBe(6);
    auth.session=null;expect((await GET(req())).status).toBe(401);expect((await PATCH(patch(body))).status).toBe(401);
  });
  it("client portal keeps unseen arrivals unread and rejects malformed or foreign receipts",async()=>{
    const a=await user("CLIENT",null), b=await user("CLIENT",null);
    const add=async(u:SessionPayload,count:number)=>db.execute(sql`INSERT INTO public.client_notifications(user_id,title,body)
      SELECT ${u.sub}::uuid,'QA','Private' FROM generate_series(1,${count})`);
    await add(a,61);await add(b,1);
    auth.session=a;
    const data=await (await clientGet()).json();
    expect(data.unreadCount).toBe(61);expect(data.notifications).toHaveLength(60);
    const ids=data.notifications.map((e:{id:string})=>e.id);
    auth.session=b;const foreign=(await (await clientGet()).json()).notifications[0].id;
    auth.session=a;
    expect((await clientPatch(patch({}))).status).toBe(400);
    expect((await clientPatch(patch({ids,scope:sessionScopeKey(b)}))).status).toBe(403);
    expect((await clientPatch(patch({ids:[foreign],scope:sessionScopeKey(a)}))).status).toBe(200);
    await add(a,1);
    expect((await clientPatch(patch({ids,scope:sessionScopeKey(a)}))).status).toBe(200);
    expect((await (await clientGet()).json()).unreadCount).toBe(2);
    auth.session=b;expect((await (await clientGet()).json()).unreadCount).toBe(1);
  });
  it("filters direction, urgent messages, internal notes and current staff permissions; disallows assisted access",async()=>{
    const t=await tenant(), owner=await user("OWNER",t), second=await user("OWNER",t), foreign=await user("OWNER",await tenant()), staff=await user("SUPER_ADMIN",null,"SUPPORT"), billing=await user("SUPER_ADMIN",null,"BILLING");
    const [ticket]=await db.insert(saasSupportTickets).values({tenantId:t,subject:"QA private",priority:"URGENT"}).returning();
    await db.insert(saasTicketMessages).values([{ticketId:ticket.id,senderRole:"OWNER",senderUserId:owner.sub,body:"Private body"},{ticketId:ticket.id,senderRole:"STAFF",senderUserId:staff.sub,body:"Private response"},{ticketId:ticket.id,senderRole:"STAFF",body:"Internal",isInternalNote:true}]);
    expect((await snapshot(owner,"support")).events.map(e=>e.kind)).toEqual(["SUPPORT_FOR_OWNER"]);
    expect((await snapshot(staff,"support")).events.some(e=>e.kind==="SUPPORT_FOR_STAFF"&&e.urgent)).toBe(true);
    expect((await snapshot(foreign,"support")).unreadCount).toBe(0);
    const event=(await snapshot(owner,"support")).events[0];
    auth.session=owner;
    await PATCH(patch({channel:"support",ids:[event.id],scope:sessionScopeKey(owner)}));
    expect((await snapshot(owner,"support")).unreadCount).toBe(0);
    expect((await snapshot(second,"support")).unreadCount).toBe(1);
    auth.session=billing;expect((await staffGet(req("support"))).status).toBe(403);
    auth.session={...owner,impersonatedByAdminId:staff.sub};expect((await GET(req())).status).toBe(403);
    expect((await GET(req("support"))).status).toBe(403);
    auth.session=staff;expect((await GET(req("support"))).status).toBe(403);
    expect((await staffGet(req("support"))).status).toBe(200);
    auth.session=owner;expect((await staffGet(req("support"))).status).toBe(403);
    expect(evaluateHostRoutePolicy({host:"staff.example.invalid",pathname:"/api/admin/notifications",configuredStaffHost:"staff.example.invalid"}).action).toBe("allow");
    expect(evaluateHostRoutePolicy({host:"app.example.invalid",pathname:"/api/admin/notifications",configuredStaffHost:"staff.example.invalid"}).action).toBe("block");
    auth.session=staff;await db.update(users).set({staffRole:"BILLING"}).where(eq(users.id,staff.sub));
    expect((await staffGet(req("support"))).status).toBe(403);
    const r=await db.execute(sql`SELECT relrowsecurity FROM pg_class WHERE relname IN ('dashboard_events','dashboard_event_reads')`);
    expect(r.rows.map(x=>x.relrowsecurity)).toEqual([true,true]);
  });
});
