import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { LegalAccount } from "@/components/legal/LegalAccount";
export const dynamic="force-dynamic";
export default async function Page(){
 const session=await getSession();
 if(!session || session.role==="SUPER_ADMIN" || session.impersonatedByAdminId || session.impersonatedByAdminJti)redirect("/login");
 return <LegalAccount/>;
}
