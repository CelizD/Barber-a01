import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { getSession, lockPrimarySessionInTx } from "@/lib/auth/session";
import { currentDocuments, ownHistory, legalInput, recordLegal, LegalConflict } from "@/modules/legal/service";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"private, no-store"};
async function handleGET() {
  const session=await getSession();
  if(!session || session.impersonatedByAdminId || session.impersonatedByAdminJti || session.role==="SUPER_ADMIN")return NextResponse.json({error:"Acceso personal requerido"},{status:403,headers});
  return NextResponse.json({documents:await currentDocuments(),history:await ownHistory({id:session.sub,tenantId:session.tenantId})},{headers});
}
async function handlePOST(request:Request) {
  const session=await getSession();
  if(!session || session.impersonatedByAdminId || session.impersonatedByAdminJti || session.role==="SUPER_ADMIN")return NextResponse.json({error:"Acceso personal requerido"},{status:403,headers});
  const parsed=legalInput.safeParse(await request.json().catch(()=>null));
  if(!parsed.success || (!parsed.data.termsId && !parsed.data.privacyId && parsed.data.marketing===undefined))return NextResponse.json({error:"Solicitud inválida"},{status:400,headers});
  try{
    const ok=await db.transaction(async tx=>{
      const user=await lockPrimarySessionInTx(tx,session);
      if(!user)return false;
      await recordLegal(tx,{id:session.sub,tenantId:session.tenantId},parsed.data,"ACCOUNT");
      return true;
    });
    return NextResponse.json(ok?{ok:true}:{error:"Sesión no válida"},{status:ok?200:403,headers});
  }catch(e){if(e instanceof LegalConflict)return NextResponse.json({error:e.message},{status:409,headers});throw e;}
}

export const GET = observeRoute("GET /api/legal", handleGET);

export const POST = observeRoute("POST /api/legal", handlePOST);
