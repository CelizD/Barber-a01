import { NextResponse } from "next/server";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { listSupportActivity } from "@/lib/support/activity";

export const dynamic = "force-dynamic";
export async function GET() {
  const auth = await requireStaffPermission("support:read");
  if ("error" in auth) return auth.error;
  return NextResponse.json(
    { events: await listSupportActivity({ staff: true }) },
    {
      headers: { "Cache-Control": "private, no-store" },
    },
  );
}
