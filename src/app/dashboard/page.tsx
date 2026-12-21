import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function DashboardIndexPage() {
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }

  switch (session.role) {
    case "SUPER_ADMIN":
      redirect("/dashboard/admin");
    case "OWNER":
      redirect("/dashboard/owner");
    case "RECEPTIONIST":
      redirect("/dashboard/reception");
    case "BARBER":
      redirect("/dashboard/barber");
    case "CLIENT":
      redirect("/dashboard/client");
    default:
      redirect("/b/vorantheus-club");
  }
}
