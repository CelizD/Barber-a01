import { redirect } from "next/navigation";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { LegalStaff } from "@/components/legal/LegalStaff";
export const dynamic="force-dynamic";
export default async function Page(){
 const auth=await requireStaffPermission("settings:write");
 if("error" in auth)redirect("/dashboard");
 return <LegalStaff/>;
}
