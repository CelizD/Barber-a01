import { withCronJob } from "@/lib/cron/store";
import { NextResponse } from "next/server";
import { processMembershipAutoRenewals } from "@/modules/memberships/service";
import { verifyCronAuthorization } from "@/lib/security/cron";

export const dynamic = "force-dynamic";

async function handleRenewals(request: Request) {
  const authError = verifyCronAuthorization(request);
  if (authError) return authError;

  const locked = await withCronJob("memberships-renew", async () => {
    return processMembershipAutoRenewals();
  });

  if (!locked.acquired) {
    return NextResponse.json({ ok: true, skipped: locked.reason });
  }

  return NextResponse.json({ ok: true, ...locked.result });
}

export async function GET(request: Request) {
  return handleRenewals(request);
}

export async function POST(request: Request) {
  return handleRenewals(request);
}
