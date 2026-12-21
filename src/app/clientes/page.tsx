import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { ClientAuthPortal } from "@/components/auth/ClientAuthPortal";

export const dynamic = "force-dynamic";

export default async function ClientesAuthPage() {
  const session = await getSession();
  if (session?.role === "CLIENT") {
    redirect("/dashboard/client");
  }
  return <ClientAuthPortal />;
}
