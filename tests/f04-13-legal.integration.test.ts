import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { db, pool } from "@/db";
import { legalDocuments } from "@/db/schema";
import { contentHash, currentDocuments, ownHistory, recordLegal } from "@/modules/legal/service";
import { eq } from "drizzle-orm";

const url=new URL(process.env.DATABASE_URL??"postgresql://localhost/disabled");
const enabled=process.env.LEGAL_INTEGRATION_TEST==="true";
if(enabled && (!["127.0.0.1","localhost"].includes(url.hostname)||url.pathname!=="/barber_release_test_legal_ci"))throw Error("Disposable legal fixture required");
describe.skipIf(!enabled)("F04.13 isolated legal evidence",()=>{
 afterAll(async()=>{await pool.end();});
 it("preserves legacy catalog and validates versioning, consent and tenant scope",async()=>{
  const plans=(await pool.query("SELECT code,price_cents,signup_available,max_barbers,max_receptionists,max_branches FROM saas_plans WHERE code IN ('starter','pro','enterprise','starter_prelaunch_2026','pro_prelaunch_2026','enterprise_prelaunch_2026')")).rows;
  for(const [code,price,old,barbers,reception,branches] of [["starter",29900,49900,3,1,1],["pro",59900,99900,12,4,2],["enterprise",149900,199900,50,15,10]] as const){
   expect(plans.find(p=>p.code===code)).toMatchObject({price_cents:price,signup_available:true,max_barbers:barbers,max_receptionists:reception,max_branches:branches});
   expect(plans.find(p=>p.code===code+"_prelaunch_2026")).toMatchObject({price_cents:old,signup_available:false});
  }
  const actors=(await pool.query("SELECT id,tenant_id FROM users WHERE tenant_id IS NOT NULL AND is_active LIMIT 2")).rows;
  expect(actors.length).toBe(2);
  const a={id:actors[0].id,tenantId:actors[0].tenant_id};
  const b={id:actors[1].id,tenantId:actors[1].tenant_id};
  expect(await currentDocuments()).toEqual({terms:null,privacy:null});
  const create=async(kind:"TERMS"|"PRIVACY",version:number)=>{
   const title="Synthetic legal fixture",body="Synthetic document, never valid for production";
   const [d]=await db.insert(legalDocuments).values({kind,version,title,body,contentHash:contentHash(kind,title,body),createdBy:a.id}).returning();
   return d;
  };
  const publish=async(id:string)=>db.update(legalDocuments).set({publishedAt:new Date(),publishedBy:a.id,reviewReference:"QA ONLY"}).where(eq(legalDocuments.id,id));
  const t=await create("TERMS",1),p=await create("PRIVACY",1);
  expect(await currentDocuments()).toEqual({terms:null,privacy:null});
  await publish(t.id);
  await expect(db.transaction(tx=>recordLegal(tx,a,undefined,"SIGNUP"))).rejects.toThrow(/no disponibles/);
  await publish(p.id);
  await expect(db.transaction(tx=>recordLegal(tx,a,undefined,"SIGNUP"))).rejects.toThrow(/vigentes/);
  const input={requestId:randomUUID(),termsId:t.id,privacyId:p.id,marketing:true,marketingPrivacyId:p.id};
  await Promise.all([db.transaction(tx=>recordLegal(tx,a,input,"SIGNUP")),db.transaction(tx=>recordLegal(tx,a,input,"SIGNUP"))]);
  expect((await ownHistory(a)).map(e=>e.action).sort()).toEqual(["ACCEPT_TERMS","ACK_PRIVACY","MARKETING_OPT_IN"]);
  expect(await ownHistory(b)).toEqual([]);
  await expect(db.transaction(tx=>recordLegal(tx,a,{...input,marketing:false},"ACCOUNT"))).rejects.toThrow(/reutilizado/);
  await db.transaction(tx=>recordLegal(tx,a,{requestId:randomUUID(),marketing:false,marketingPrivacyId:p.id},"ACCOUNT"));
  expect((await ownHistory(a))[0].action).toBe("MARKETING_OPT_OUT");
  await expect(db.update(legalDocuments).set({body:"Illicit editing of legal document"}).where(eq(legalDocuments.id,t.id))).rejects.toThrow();
  await expect(pool.query("DELETE FROM legal_acceptances WHERE user_id=$1",[a.id])).rejects.toThrow(/IMMUTABLE/);
  await expect(pool.query("INSERT INTO legal_acceptances(user_id,tenant_id,document_id,content_hash,action,source,request_id) VALUES($1,$2,$3,$4,'ACCEPT_TERMS','ACCOUNT',$5)",[a.id,randomUUID(),t.id,t.contentHash,randomUUID()])).rejects.toThrow(/SCOPE_INVALID/);
  const next=await create("TERMS",2); await publish(next.id);
  await expect(db.transaction(tx=>recordLegal(tx,a,{requestId:randomUUID(),termsId:t.id},"ACCOUNT"))).rejects.toThrow(/cambiaron/);
  expect((await currentDocuments()).terms?.id).toBe(next.id);
  expect((await ownHistory(a)).length).toBe(4);
  expect((await pool.query("SELECT count(*)::int AS n FROM audit_logs WHERE actor_user_id=$1 AND action LIKE 'LEGAL_%'",[a.id])).rows[0].n).toBe(4);
 });
});
