import Link from "next/link";
import { notFound } from "next/navigation";
import { currentDocuments, publishedVersion } from "@/modules/legal/service";
export const dynamic="force-dynamic";
export default async function LegalPage({params,searchParams}:{params:Promise<{kind:string}>;searchParams:Promise<{version?:string}>}){
  const {kind}=await params;
  if(kind!=="terminos" && kind!=="privacidad")notFound();
  const docs=await currentDocuments();
  const {version}=await searchParams;
  const doc=version?await publishedVersion(kind==="terminos"?"TERMS":"PRIVACY",version):kind==="terminos"?docs.terms:docs.privacy;
  if(version&&!doc)notFound();
  return <main className="max-w-3xl mx-auto p-6 sm:p-12 min-h-screen">
    <Link href="/" className="text-[#d4b06a]">Volver al inicio</Link>
    <h1 className="text-3xl font-semibold mt-6">{doc?.title??(kind==="terminos"?"Términos y condiciones":"Aviso de privacidad")}</h1>
    {doc?<><p className="text-sm text-[#86868b] my-4">Versión {doc.version} · {doc.publishedAt?.toISOString().slice(0,10)}</p><article className="whitespace-pre-wrap break-words leading-relaxed">{doc.body}</article></>:<p className="mt-5">Documento pendiente de publicación y revisión legal. No se solicita aceptación de borradores.</p>}
  </main>;
}
