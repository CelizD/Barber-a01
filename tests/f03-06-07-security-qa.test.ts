import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createHmac } from "node:crypto";
import { readBoundedText } from "@/lib/security/bounded-body";
import { middleware } from "@/middleware";
import { isStaffGateEnabled, verifyStaffGateCredentials, verifyStaffGateToken } from "@/lib/security/staff-gate";
import { POST as gate } from "@/app/api/staff/gate/route";
import { POST as payments } from "@/app/api/webhooks/payments/route";
import { POST as quote } from "@/app/api/public/[slug]/products/quote/route";
import { verifyStripeWebhookSignature } from "@/lib/integrations/payments";
import { auditProductionEnv } from "../scripts/production-env-audit";
import { pool } from "@/db";
import { getTenantOpeningHours, saveTenantOpeningHours } from "@/modules/schedules/service";
import { randomUUID } from "node:crypto";

afterEach(()=>vi.unstubAllEnvs());

function streamed(chunks:Uint8Array[], onCancel?:()=>void) {
  let i=0;
  const body=new ReadableStream<Uint8Array>({pull(c){ if(i<chunks.length)c.enqueue(chunks[i++]);else c.close(); },cancel(){onCancel?.();}});
  return new Request("http://127.0.0.1/api/fixture",{method:"POST",body,duplex:"half"} as RequestInit & {duplex:"half"});
}
const enc=new TextEncoder();
describe("F03.06.07 bounded request bodies",()=>{
  it("counts UTF-8 bytes across chunks and preserves signed input",async()=>{
    const raw='{"name":"México 💈"}';
    const bytes=enc.encode(raw);
    const text=await readBoundedText(streamed([bytes.slice(0,11),bytes.slice(11)]),bytes.length);
    expect(text).toBe(raw);
    const t=Math.floor(Date.now()/1000);
    const secret="synthetic-signing-key";
    const sig=createHmac("sha256",secret).update(t+"."+raw).digest("hex");
    expect(verifyStripeWebhookSignature(text,`t=${t},v1=${sig}`,secret)).toBe(true);
    await expect(readBoundedText(streamed([bytes]),bytes.length-1)).rejects.toMatchObject({status:413});
  });
  it("rejects oversized streams without Content-Length and cancels the remaining upload",async()=>{
    const cancel=vi.fn();
    const request=streamed([new Uint8Array(4),new Uint8Array(4),new Uint8Array(4),new Uint8Array(4)],cancel);
    await expect(readBoundedText(request,6)).rejects.toMatchObject({status:413});
    expect(cancel).toHaveBeenCalledOnce();
    await expect(readBoundedText(new Request("http://localhost",{method:"POST",headers:{"Content-Length":"1000"},body:"x"}),10)).rejects.toMatchObject({status:413});
  });
  it("rejects malformed UTF-8 and malformed or false lengths",async()=>{
    await expect(readBoundedText(streamed([new Uint8Array([0xff])]),10)).rejects.toMatchObject({status:400});
    for(const length of ["1,2","-1","4"]) {
      await expect(readBoundedText(new Request("http://localhost",{method:"POST",headers:{"Content-Length":length},body:"xy"}),10)).rejects.toMatchObject({status:400});
    }
  });
  it("rejects oversized webhook and quote before any signature or database operation",async()=>{
    const res=await payments(streamed([new Uint8Array(262145)]));
    expect(res.status).toBe(413);
    const q=await quote(streamed([new Uint8Array(4097)]),{params:Promise.resolve({slug:"synthetic"})});
    expect(q.status).toBe(413);
  });
});
describe("F03.06.07 Staff fail-closed configuration",()=>{
  it("blocks Staff middleware and endpoint if explicitly enabled without credentials, preserving health",async()=>{
    vi.stubEnv("STAFF_APP_HOST","staff.example.invalid");
    vi.stubEnv("STAFF_GATE_ENABLED","true");
    vi.stubEnv("STAFF_BASIC_USER","fixture");
    vi.stubEnv("STAFF_BASIC_PASS","");
    expect(isStaffGateEnabled()).toBe(true);
    expect(verifyStaffGateCredentials("fixture","anything")).toBe(false);
    expect(await verifyStaffGateToken(null)).toBe(false);
    for(const path of ["/login","/api/admin/observability","/staff-gate","/api/staff/gate"]) {
      const res=await middleware(new NextRequest("https://staff.example.invalid"+path,{headers:{host:"staff.example.invalid"}}));
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    const health=await middleware(new NextRequest("https://staff.example.invalid/api/health",{headers:{host:"staff.example.invalid"}}));
    expect(health.status).toBe(200);
    expect((await gate(new Request("http://localhost/api/staff/gate",{method:"POST",body:"{}"}))).status).toBe(503);
    expect(auditProductionEnv({STAFF_GATE_ENABLED:"true",STAFF_BASIC_USER:"fixture"}).find(x=>x.variable==="STAFF_BASIC_PASS")?.status).toBe("BLOCK");
  });
  it("retains deliberate disabled mode and rejects an oversized enabled gate body",async()=>{
    vi.stubEnv("STAFF_GATE_ENABLED","false");
    expect((await gate(new Request("http://localhost/api/staff/gate",{method:"POST",body:"{}"}))).status).toBe(200);
    vi.stubEnv("STAFF_GATE_ENABLED","true");
    vi.stubEnv("STAFF_BASIC_USER","fixture");
    vi.stubEnv("STAFF_BASIC_PASS","fixture-password");
    expect((await gate(streamed([new Uint8Array(8193)]))).status).toBe(413);
  });
});
describe("F03.06.07 actual PostgreSQL Data API boundary",()=>{
  it("stores and reads migrated opening hours without creating an unprotected table",async()=>{
    const id=randomUUID();
    await pool.query("INSERT INTO public.tenants(id,slug,name) VALUES($1,$2,'Synthetic opening hours')",[id,id]);
    try{
      const days=(await getTenantOpeningHours(id)).map(d=>({...d,openTime:"10:00",closeTime:"18:00"}));
      expect(days).toHaveLength(7);
      await saveTenantOpeningHours({tenantId:id,days,applyToBarbers:false});
      expect(await getTenantOpeningHours(id)).toEqual(days);
      const {rows}=await pool.query("SELECT relrowsecurity FROM pg_class WHERE oid='public.tenant_opening_hours'::regclass");
      expect(rows[0].relrowsecurity).toBe(true);
    }finally{await pool.query("DELETE FROM public.tenants WHERE id=$1",[id]);}
  });
  it("all public base tables are RLS-enabled; PUBLIC and browser roles lack table privileges",async()=>{
    const {rows}=await pool.query(`SELECT c.relname, c.relkind, c.relrowsecurity,
      EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee=0) AS public_grant
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m') ORDER BY c.relname`);
    expect(rows.length).toBeGreaterThan(100);
    expect(rows.filter(r=>['r','p'].includes(r.relkind)&&!r.relrowsecurity)).toEqual([]);
    expect(rows.filter(r=>r.public_grant)).toEqual([]);
    expect(rows.find(r=>r.relname==="_migrations")?.relrowsecurity).toBe(true);
    const roles=(await pool.query("SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated')")).rows;
    for(const {rolname} of roles){
      const grants=await pool.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m') AND has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')`,[rolname]);
      expect(grants.rows).toEqual([]);
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query(rolname==="anon"?"SET LOCAL ROLE anon":"SET LOCAL ROLE authenticated");
        await expect(client.query("SELECT name FROM public._migrations")).rejects.toMatchObject({code:"42501"});
      }finally{await client.query("ROLLBACK");client.release();}
    }
  });
});
