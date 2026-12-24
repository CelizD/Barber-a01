import { createHash } from "node:crypto";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, legalAcceptances, legalDocuments } from "@/db/schema";
import type { SessionTx } from "@/lib/auth/session";
type Reader = Pick<SessionTx,"select">;
export const legalInput = z.object({
  requestId: z.string().uuid(),
  termsId: z.string().uuid().optional(),
  privacyId: z.string().uuid().optional(),
  marketing: z.boolean().optional(),
  marketingPrivacyId: z.string().uuid().optional(),
}).strict();
export type LegalInput = z.infer<typeof legalInput>;
export class LegalConflict extends Error {}
export function contentHash(kind:string,title:string,body:string) {
  return createHash("sha256").update(JSON.stringify([kind,title,body])).digest("hex");
}
export async function lockLegal(tx:SessionTx) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(49130713)`);
}
export async function currentDocuments(reader:Reader=db) {
  const rows=await reader.select({id:legalDocuments.id,kind:legalDocuments.kind,version:legalDocuments.version,title:legalDocuments.title,body:legalDocuments.body,contentHash:legalDocuments.contentHash,publishedAt:legalDocuments.publishedAt})
    .from(legalDocuments).where(isNotNull(legalDocuments.publishedAt)).orderBy(desc(legalDocuments.version));
  return {terms:rows.find(r=>r.kind==="TERMS")??null,privacy:rows.find(r=>r.kind==="PRIVACY")??null};
}
export async function publishedVersion(kind:"TERMS"|"PRIVACY", id:string) {
  if(!z.string().uuid().safeParse(id).success)return null;
  const [doc]=await db.select().from(legalDocuments).where(and(eq(legalDocuments.kind,kind),eq(legalDocuments.id,id),isNotNull(legalDocuments.publishedAt)));
  return doc??null;
}
export type CurrentDocuments=Awaited<ReturnType<typeof currentDocuments>>;
export function validateLegal(input:LegalInput|undefined,docs:CurrentDocuments,signup:boolean) {
  if (signup && (!!docs.terms !== !!docs.privacy)) throw new LegalConflict("Documentos legales aún no disponibles.");
  if (signup && docs.terms && docs.privacy && (!input || input.termsId!==docs.terms.id || input.privacyId!==docs.privacy.id))
    throw new LegalConflict("Revisa y acepta las versiones legales vigentes.");
  if (input?.termsId && input.termsId!==docs.terms?.id || input?.privacyId && input.privacyId!==docs.privacy?.id ||
      input?.marketing!==undefined && (!docs.privacy || input.marketingPrivacyId!==docs.privacy.id) || input?.marketingPrivacyId && input.marketing===undefined)
    throw new LegalConflict("Los documentos cambiaron. Recarga la página.");
}
export async function recordLegal(tx:SessionTx,actor:{id:string;tenantId:string|null},input:LegalInput|undefined,source:"SIGNUP"|"ACCOUNT") {
  await lockLegal(tx);
  const docs=await currentDocuments(tx);
  validateLegal(input,docs,source==="SIGNUP");
  if(!input)return;
  const changes: {doc:NonNullable<CurrentDocuments["terms"]>;action:typeof legalAcceptances.$inferInsert.action}[]=[];
  if(input.termsId && docs.terms)changes.push({doc:docs.terms,action:"ACCEPT_TERMS"});
  if(input.privacyId && docs.privacy)changes.push({doc:docs.privacy,action:"ACK_PRIVACY"});
  if(input.marketing!==undefined && docs.privacy)changes.push({doc:docs.privacy,action:input.marketing?"MARKETING_OPT_IN":"MARKETING_OPT_OUT"});
  // A retried request ID must never change the intended marketing choice.
  const prior=await tx.select().from(legalAcceptances).where(and(eq(legalAcceptances.userId,actor.id),eq(legalAcceptances.requestId,input.requestId)));
  if(prior.some(p=>p.tenantId!==actor.tenantId || !changes.some(c=>c.action===p.action && c.doc.id===p.documentId)))
    throw new LegalConflict("Identificador de solicitud reutilizado.");
  for(const {doc,action} of changes){
    const [event]=await tx.insert(legalAcceptances).values({userId:actor.id,tenantId:actor.tenantId,documentId:doc.id,contentHash:doc.contentHash,action,source,requestId:input.requestId}).onConflictDoNothing().returning();
    if(event) await tx.insert(auditLogs).values({actorUserId:actor.id,tenantId:actor.tenantId,action:"LEGAL_"+action,entityType:"legal_acceptance",entityId:event.id,metadataJson:{documentId:doc.id,version:doc.version,hash:doc.contentHash,source}});
  }
}
export async function ownHistory(actor:{id:string;tenantId:string|null}) {
  return db.select({id:legalAcceptances.id,documentId:legalAcceptances.documentId,action:legalAcceptances.action,contentHash:legalAcceptances.contentHash,createdAt:legalAcceptances.createdAt,source:legalAcceptances.source,version:legalDocuments.version})
    .from(legalAcceptances).innerJoin(legalDocuments,eq(legalDocuments.id,legalAcceptances.documentId))
    .where(and(eq(legalAcceptances.userId,actor.id),sql`${legalAcceptances.tenantId} IS NOT DISTINCT FROM ${actor.tenantId}::uuid`))
    .orderBy(desc(legalAcceptances.createdAt),desc(legalAcceptances.id)).limit(100);
}
