import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { desc,eq,sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs,legalDocuments } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { lockPrimarySessionInTx } from "@/lib/auth/session";
import { hasStaffPermission,resolveStaffRole } from "@/lib/security/staff-permissions";
import { contentHash,lockLegal } from "@/modules/legal/service";
const schema=z.discriminatedUnion("action",[
  z.object({action:z.literal("draft"),kind:z.enum(["TERMS","PRIVACY"]),title:z.string().trim().min(3).max(160),body:z.string().trim().min(10).max(50000)}).strict(),
  z.object({action:z.literal("publish"),id:z.string().uuid(),reviewReference:z.string().trim().min(3).max(200),confirmed:z.literal(true)}).strict(),
]);
const headers={"Cache-Control":"private, no-store"};
async function handleGET(){
  const auth=await requireStaffPermission("settings:write");if("error" in auth)return auth.error;
  return NextResponse.json({documents:await db.select().from(legalDocuments).orderBy(desc(legalDocuments.version)).limit(100),publicationEnabled:process.env.LEGAL_PUBLICATION_ENABLED==="true" && auth.staffRole==="SUPER_ADMIN"},{headers});
}
async function handlePOST(request:Request){
  const auth=await requireStaffPermission("settings:write");if("error" in auth)return auth.error;
  const data=schema.safeParse(await request.json().catch(()=>null));if(!data.success)return NextResponse.json({error:"Datos inválidos"},{status:400,headers});
  const input=data.data;
  return db.transaction(async tx=>{
    const user=await lockPrimarySessionInTx(tx,auth.session);
    const staffRole=user && resolveStaffRole(user.staffRole);
    if(!staffRole || !hasStaffPermission(staffRole,"settings:write"))return NextResponse.json({error:"Permiso insuficiente"},{status:403,headers});
    await lockLegal(tx);
    if(input.action==="draft"){
      const [last]=await tx.select({version:sql<number>`coalesce(max(${legalDocuments.version}),0)::int`}).from(legalDocuments).where(eq(legalDocuments.kind,input.kind));
      const [doc]=await tx.insert(legalDocuments).values({kind:input.kind,version:last.version+1,title:input.title,body:input.body,contentHash:contentHash(input.kind,input.title,input.body),createdBy:auth.session.sub}).returning();
      await tx.insert(auditLogs).values({actorUserId:auth.session.sub,action:"LEGAL_DRAFT_CREATED",entityType:"legal_document",entityId:doc.id,metadataJson:{kind:doc.kind,version:doc.version,hash:doc.contentHash}});
      return NextResponse.json({ok:true,id:doc.id},{status:201,headers});
    }
    if(process.env.LEGAL_PUBLICATION_ENABLED!=="true" || staffRole!=="SUPER_ADMIN")return NextResponse.json({error:"Publicación legal deshabilitada o no autorizada"},{status:403,headers});
    const [doc]=await tx.select().from(legalDocuments).where(eq(legalDocuments.id,input.id));
    if(!doc || doc.publishedAt)return NextResponse.json({error:"Versión no disponible"},{status:409,headers});
    const [latest]=await tx.select().from(legalDocuments).where(eq(legalDocuments.kind,doc.kind)).orderBy(desc(legalDocuments.version)).limit(1);
    if(latest.id!==doc.id)return NextResponse.json({error:"Solo se publica la versión más reciente"},{status:409,headers});
    await tx.update(legalDocuments).set({publishedAt:new Date(),publishedBy:auth.session.sub,reviewReference:input.reviewReference}).where(eq(legalDocuments.id,doc.id));
    await tx.insert(auditLogs).values({actorUserId:auth.session.sub,action:"LEGAL_DOCUMENT_PUBLISHED",entityType:"legal_document",entityId:doc.id,metadataJson:{kind:doc.kind,version:doc.version,hash:doc.contentHash}});
    return NextResponse.json({ok:true},{headers});
  });
}

export const GET = observeRoute("GET /api/admin/legal", handleGET);

export const POST = observeRoute("POST /api/admin/legal", handlePOST);
