import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { randomInt, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import { generateCurrentTotpCode } from "../src/lib/auth/totp";
import type { RuntimeSnapshot } from "../src/lib/observability/runtime";
import { loadDatabase, loadSummary, runWorkers, type Sample } from "./performance-load-utils";

const tag = "barber-f030606-" + randomUUID().slice(0,8);
type Fixture = { tenant_id:string; barber_id:string; service_id:string };
type ResponseBody = { status?:string; db?:string; clients?:unknown[]; slots?:{startsAt:string;endsAt:string;label:string}[]; authenticated?:boolean; runtime?:RuntimeSnapshot; appointment?:{id:string} };
const report: {environment?:object; stages:object[]; bookings?:object; saturation?:object; reconnect?:object; recoveryLoad?:object} = {stages:[]};
const round = (n:number) => Math.round(n*100)/100;

async function main() {
  const database = loadDatabase(process.env.DATABASE_URL, process.env.PERF_LOCAL_CONFIRM);
  // Only a locally built standalone server, not an arbitrary existing origin.
  const standalone = resolve(".next/standalone");
  assert.ok(existsSync(resolve(standalone,"server.js")), "Run pnpm build locally first");
  for (const filename of [".env",".env.local",".env.production",".env.production.local"])
    assert.ok(!existsSync(resolve(standalone,filename)), "Standalone must not contain dotenv files");
  const encryption = process.env.ENCRYPTION_KEY;
  assert.ok(encryption && encryption.length >= 32, "Synthetic seed encryption key required");
  const db = new pg.Client({ connectionString:database, connectionTimeoutMillis:5000, application_name:tag+"-driver" });
  await db.connect();
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const {rows:[state]} = await db.query("SELECT current_database() AS name, current_setting('server_version') AS version, (SELECT count(*)::int FROM push_subscriptions) AS pushes, (SELECT count(*)::int FROM appointments WHERE booking_contact_name='F03.06.06 synthetic') AS previous");
    assert.equal(state.name, new URL(database).pathname.slice(1));
    assert.equal(state.pushes,0,"No push destinations allowed");
    assert.equal(state.previous,0,"Use a freshly seeded database for each run");
    const {rows:fixtures} = await db.query<Fixture>(`SELECT DISTINCT ON (b.id) t.id tenant_id,b.id barber_id,s.id service_id
      FROM tenants t JOIN barbers b ON b.tenant_id=t.id AND b.is_active
      JOIN barber_services bs ON bs.tenant_id=t.id AND bs.barber_id=b.id
      JOIN services s ON s.id=bs.service_id AND s.tenant_id=t.id AND s.is_active
      WHERE t.slug='vorantheus-club' ORDER BY b.id,s.duration_minutes,s.id LIMIT 2`);
    assert.equal(fixtures.length,2,"Seed two barbers first");
    const listener = createServer();
    await new Promise<void>((yes,no) => { listener.once("error",no); listener.listen(0,"127.0.0.1",yes); });
    const address = listener.address();
    assert.ok(address && typeof address !== "string");
    const port = address.port;
    await new Promise<void>((yes,no) => listener.close(err => err ? no(err):yes()));
    const origin = "http://127.0.0.1:"+port;
    // Deliberately do not inherit provider credentials, proxy, or deployment variables.
    child = spawn(process.execPath,[resolve(standalone,"server.js")],{
      cwd:standalone, env:{
        PATH:process.env.PATH, HOME:process.env.HOME, TZ:"UTC", NODE_ENV:"production",
        HOSTNAME:"127.0.0.1", PORT:String(port), APP_URL:origin, DATABASE_URL:database,
        DATABASE_SSL:"false", DIRECT_URL:database, JWT_SECRET:"local-only-f030606-fixture-secret-0123456789",
        ENCRYPTION_KEY:encryption, COOKIE_SECURE:"false", NOTIFICATIONS_MODE:"sandbox", PAYMENTS_MODE:"sandbox",
        NEXT_TELEMETRY_DISABLED:"1", PGAPPNAME:tag,
      }, stdio:["ignore","pipe","inherit"],
    });
    child.stdout?.pipe(process.stderr);
    const request = async (path:string, body?:object, cookies?:Map<string,string>) => {
      assert.ok(child?.exitCode === null && child.signalCode === null,"Local server stopped");
      const response = await fetch(origin+path,{method:body?"POST":"GET",redirect:"error", cache:"no-store",
        signal:AbortSignal.timeout(15000), headers:{Origin:origin,Cookie:[...(cookies?.values()??[])].join("; "),...(body?{"Content-Type":"application/json"}:{})},
        body:body?JSON.stringify(body):undefined});
      if(cookies) for(const raw of response.headers.getSetCookie()) {
        const value=raw.split(";")[0]; cookies.set(value.split("=")[0],value);
      }
      const id=response.headers.get("x-request-id");
      const json=await response.json() as ResponseBody;
      return {status:response.status,json,id};
    };
    let ready=false;
    for(let i=0;i<40;i++) {
      try { const health=await request("/api/health"); if(health.status===200 && health.json.db==="connected"){ready=true;break;} } catch { /* startup */ }
      await delay(250);
    }
    assert.ok(ready,"Local server failed to start");
    // Verify the private app pool really connected to this exact disposable DB.
    assert.ok(Number((await db.query("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1",[tag])).rows[0].count)>0,"Server DB identity not confirmed");
    const owner = new Map<string,string>(), staff = new Map<string,string>();
    assert.equal((await request("/api/auth/login",{email:"owner@vorantheus.com",password:"Owner123!"},owner)).status,200);
    const email="admin@vorantheus.com";
    assert.equal((await request("/api/auth/login",{email,password:"Admin123!"},staff)).json.status,"REQUIRES_2FA");
    assert.equal((await request("/api/auth/2fa/verify",{code:generateCurrentTotpCode("JBSWY3DPEHPK3PXP",email)},staff)).status,200);
    async function metrics() {
      const res=await request("/api/admin/observability",undefined,staff);
      assert.equal(res.status,200);
      assert.ok(res.json.runtime && res.json.runtime.scope==="process");
      return res.json.runtime;
    }
    const day=new Date(Date.now()+180*86400000);
    while(day.getUTCDay()===0) day.setUTCDate(day.getUTCDate()+1);
    const date=day.toISOString().slice(0,10);
    const availability=(f:Fixture)=>"/api/public/vorantheus-club/availability?"+new URLSearchParams({barberId:f.barber_id,serviceId:f.service_id,date});
    const slotLists=await Promise.all(fixtures.map(async f=>{
      const res=await request(availability(f)); assert.equal(res.status,200); assert.ok(res.json.slots && res.json.slots.length>=3); return res.json.slots;
    }));
    const before=await metrics();
    report.environment={postgres:state.version,poolMax:before.pool.max,platform:process.platform,node:process.version,workload:"70% availability, 20% CRM, 10% health; closed-loop"};
    async function sample(route:string,path:string,body?:object,cookies?:Map<string,string>):Promise<Sample>{
      const started=performance.now();
      try{
        const res=await request(path,body,cookies);
        const validId=!!res.id && /^[a-f0-9-]{36}$/i.test(res.id);
        const valid=validId && (route==="availability"?res.status===200&&Array.isArray(res.json.slots):route==="crm"?res.status===200&&Array.isArray(res.json.clients)&&res.json.clients.length<=20:route==="health"?res.status===200&&res.json.db==="connected":route==="booking"?[201,409,400,429].includes(res.status):false);
        return {route,ms:performance.now()-started,status:res.status,valid};
      }catch{return {route,ms:performance.now()-started,status:0,valid:false};}
    }
    const work=(i:number)=>i%10===0?sample("health","/api/health"):i%10<=2?sample("crm","/api/clients?limit=20&view=crm",undefined,owner):sample("availability",availability(fixtures[i%2]));
    await runWorkers(5,25,work);
    for(const [concurrency,total] of [[10,100],[25,250],[50,500],[100,1000],[25,1500]]){
      const begin=await metrics();
      const start=performance.now();
      const results=await runWorkers(concurrency,total,work);
      const elapsed=performance.now()-start;
      const end=await metrics();
      const summary=loadSummary(results,elapsed);
      const group={concurrency,...summary, perRoute:Object.fromEntries(["availability","crm","health"].map(route=>[route,loadSummary(results.filter(x=>x.route===route),elapsed)])),
        resource:{rssStartMiB:begin.process.rssMiB,rssEndMiB:end.process.rssMiB,heapEndMiB:end.process.heapUsedMiB,cpuPercentOfOneCore:round((end.process.cpuUserMs+end.process.cpuSystemMs-begin.process.cpuUserMs-begin.process.cpuSystemMs)*100/elapsed),poolEnd:end.pool}};
      report.stages.push(group);
      console.error("Load stage:",JSON.stringify({concurrency,total,p95Ms:summary.p95Ms,rps:summary.requestsPerSecond,invalid:summary.invalid}));
      assert.equal(summary.invalid,0,"Unexpected normal-load response");
    }
    const prefix="+525599"+String(randomInt(1000,10000));
    const phones=Array.from({length:26},(_,i)=>prefix+String(i).padStart(2,"0"));
    const booking=(f:Fixture,slot:string,i:number)=>sample("booking","/api/public/vorantheus-club/bookings",{barberId:f.barber_id,serviceId:f.service_id,startsAtIso:slot,clientName:"F03.06.06 synthetic",clientPhone:phones[i]});
    const start=performance.now();
    const race=await runWorkers(24,24,i=>booking(fixtures[0],slotLists[0][0].startsAt,i));
    const raceElapsed=performance.now()-start;
    const independent=await Promise.all([booking(fixtures[0],slotLists[0].at(-1)!.startsAt,24),booking(fixtures[1],slotLists[1][0].startsAt,25)]);
    const throttle=await runWorkers(10,10,()=>sample("booking","/api/public/vorantheus-club/bookings",{}));
    const {rows:[integrity]}=await db.query(`SELECT
      (SELECT count(*)::int FROM appointments WHERE tenant_id=$1 AND booking_contact_phone=ANY($2::text[])) AS appointments,
      (SELECT count(*)::int FROM clients WHERE tenant_id=$1 AND phone=ANY($2::text[])) AS clients,
      (SELECT count(*)::int FROM appointments WHERE tenant_id=$1 AND barber_id=$3 AND starts_at=$4::timestamptz AND booking_contact_phone=ANY($2::text[])) AS same_slot`,
      [fixtures[0].tenant_id,phones,fixtures[0].barber_id,slotLists[0][0].startsAt]);
    report.bookings={race:loadSummary(race,raceElapsed),independent:independent.map(r=>r.status),throttle:throttle.map(r=>r.status),integrity};
    assert.equal(race.filter(r=>r.status===201).length,1);
    assert.equal(race.filter(r=>r.status===409).length,23);
    assert.ok(race.every(r=>r.valid)&&independent.every(r=>r.valid)&&throttle.every(r=>r.valid));
    assert.deepEqual(independent.map(r=>r.status),[201,201]);
    assert.equal(throttle.filter(r=>r.status===400).length,4);
    assert.equal(throttle.filter(r=>r.status===429).length,6);
    assert.deepEqual(integrity,{appointments:3,clients:3,same_slot:1});
    // Force pool contention with an isolated table lock. Limit lock lifetime even on failure.
    await db.query("BEGIN");
    let pending:Promise<Sample[]>|undefined;
    try {
      await db.query("SET LOCAL lock_timeout='2s'; SET LOCAL idle_in_transaction_session_timeout='12s'; LOCK TABLE tenants IN ACCESS EXCLUSIVE MODE");
      const lockStarted=performance.now();
      pending=runWorkers(16,16,()=>sample("availability",availability(fixtures[0])));
      let blocked=0;
      for(let i=0;i<30;i++){
        await db.query("SELECT pg_stat_clear_snapshot()");
        blocked=Number((await db.query("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1 AND wait_event_type='Lock'",[tag])).rows[0].count);
        if(blocked===before.pool.max) break;
        await delay(100);
      }
      assert.equal(blocked,before.pool.max,"Expected every application connection blocked");
      const health=sample("health","/api/health");
      const started=performance.now();
      await delay(5700);
      await db.query("ROLLBACK");
      const lockMs=performance.now()-lockStarted;
      const [contended,unavailable]=await Promise.all([pending,health]);
      pending=undefined;
      const recoveryStart=performance.now();
      const recovered=await sample("health","/api/health");
      const bookingRead=await sample("availability",availability(fixtures[0]));
      report.saturation={blockedConnections:blocked,forcedLockMs:round(lockMs),healthDuring:unavailable.status,healthLatencyMs:round(unavailable.ms),statuses:loadSummary(contended,performance.now()-started).statuses,healthAfter:recovered.status,recoveryMs:round(performance.now()-recoveryStart),availabilityAfter:bookingRead.status};
      assert.equal(unavailable.status,503);
      assert.ok(contended.some(r=>r.status===500));
      assert.ok(contended.every(r=>r.status===200||r.status===500));
      assert.ok(recovered.valid&&bookingRead.valid);
    }finally{
      await db.query("ROLLBACK").catch(()=>undefined);
      await pending?.catch(()=>undefined);
    }
    // Terminate only idle connections belonging to this spawned local process.
    const {rows:killed}=await db.query("SELECT pg_terminate_backend(pid) AS ended FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1 AND state='idle'",[tag]);
    assert.ok(killed.length>0 && killed.every(r=>r.ended));
    await delay(250);
    const restored=await sample("health","/api/health");
    const final=await metrics();
    report.reconnect={terminatedIdle:killed.length,health:restored.status,healthMs:round(restored.ms),pool:final.pool,internalFailures:final.internalFailures,alerts:final.alerts};
    assert.ok(restored.valid);
    assert.equal(final.pool.waiting,0);
    const recoveredStart=performance.now();
    const recoveredLoad=await runWorkers(10,100,work);
    report.recoveryLoad=loadSummary(recoveredLoad,performance.now()-recoveredStart);
    assert.ok(recoveredLoad.every(r=>r.valid),"Unexpected failure after reconnect");
    console.log(JSON.stringify(report,null,2));
  } finally {
    if(child && child.exitCode===null && child.signalCode===null){child.kill("SIGTERM"); await Promise.race([new Promise<void>(yes=>child!.once("exit",()=>yes())),delay(2000)]); if(child.exitCode===null&&child.signalCode===null)child.kill("SIGKILL");}
    await db.end();
  }
}
main().catch(e=>{ console.error("Local load certification failed:",e instanceof Error?e.message:"unknown"); console.log(JSON.stringify(report,null,2)); process.exitCode=1; });
