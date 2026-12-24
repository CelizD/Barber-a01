"use client";
import Link from "next/link";
import { useEffect,useState } from "react";
type Doc={id:string;title:string;version:number;body:string};
type Event={id:string;documentId:string;action:string;version:number;createdAt:string};
type Payload={documents:{terms:Doc|null;privacy:Doc|null};history:Event[]};
export function LegalAccount(){
 const [data,setData]=useState<Payload|null>(null),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 const [terms,setTerms]=useState(false),[privacy,setPrivacy]=useState(false),[marketing,setMarketing]=useState<"none"|"yes"|"no">("none");
 async function load(){try{const r=await fetch("/api/legal",{cache:"no-store"});if(!r.ok)throw Error();setData(await r.json());}catch{setMessage("No se pudo consultar el historial.");}}
 useEffect(()=>{void load();},[]);
 async function save(){if(!data)return;setBusy(true);setMessage("");
 try{const r=await fetch("/api/legal",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({requestId:crypto.randomUUID(),termsId:terms?data.documents.terms?.id:undefined,privacyId:privacy?data.documents.privacy?.id:undefined,marketingPrivacyId:marketing!=="none"?data.documents.privacy?.id:undefined,marketing:marketing==="none"?undefined:marketing==="yes"})});const result=await r.json();if(!r.ok){setMessage(result.error);return;}setTerms(false);setPrivacy(false);setMarketing("none");setMessage("Preferencias registradas.");await load();}catch{setMessage("No se pudo guardar.");}finally{setBusy(false);}}
 return <main className="max-w-3xl mx-auto p-6 space-y-5"><Link href="/dashboard">Volver al panel</Link><h1 className="text-2xl font-semibold">Documentos legales y consentimiento</h1>
 {data&&<><div className="surface-card p-5 space-y-4">{data.documents.terms&&<label className="block"><input type="checkbox" checked={terms} onChange={e=>setTerms(e.target.checked)}/> Acepto <Link target="_blank" href={`/legal/terminos?version=${data.documents.terms?.id}`} className="underline">{data.documents.terms.title} v{data.documents.terms.version}</Link></label>}
 {data.documents.privacy&&<><label className="block"><input type="checkbox" checked={privacy} onChange={e=>setPrivacy(e.target.checked)}/> He leído <Link target="_blank" href={`/legal/privacidad?version=${data.documents.privacy?.id}`} className="underline">{data.documents.privacy.title} v{data.documents.privacy.version}</Link></label><fieldset><legend>Marketing opcional (no modifica las preferencias de campañas de cada barbería)</legend><label className="block"><input type="radio" name="marketing" checked={marketing==="none"} onChange={()=>setMarketing("none")}/> Sin cambios</label><label className="block"><input type="radio" name="marketing" checked={marketing==="yes"} onChange={()=>setMarketing("yes")}/> Autorizo comunicaciones comerciales de la plataforma</label><label className="block"><input type="radio" name="marketing" checked={marketing==="no"} onChange={()=>setMarketing("no")}/> No autorizo / retiro autorización</label></fieldset></>}
 {!data.documents.terms&&!data.documents.privacy&&<p>No hay documentos publicados.</p>}
 <button className="btn-primary px-4 py-2" disabled={busy||(!terms&&!privacy&&marketing==="none")} onClick={save}>Guardar consentimiento</button></div>
 <h2 className="text-xl">Historial personal</h2>{data.history.length===0?<p>Sin registros.</p>:<ul className="space-y-2">{data.history.map(e=><li key={e.id}>{({ACCEPT_TERMS:"Términos aceptados",ACK_PRIVACY:"Aviso leído",MARKETING_OPT_IN:"Marketing autorizado",MARKETING_OPT_OUT:"Marketing retirado"} as Record<string,string>)[e.action]} · v{e.version} · {new Date(e.createdAt).toLocaleString("es-MX")}</li>)}</ul>}</>}
 <p role="status">{message}</p></main>;
}
