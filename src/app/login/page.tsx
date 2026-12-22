import { headers } from "next/headers";
import { LoginClient } from "@/components/auth/LoginClient";
import { isStaffHostname } from "@/lib/security/hosts";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const hdrs = await headers();
  const host = hdrs.get("host");
  const isStaffHost = isStaffHostname(host);
  return <LoginClient isStaffHost={isStaffHost} sessionEnded={(await searchParams).reason === "session-ended"} />;
}
