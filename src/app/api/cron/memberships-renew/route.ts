import { observeRoute } from "@/lib/observability/route";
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

async function handleGET(request: Request) {
  return handleRenewals(request);
}

async function handlePOST(request: Request) {
  return handleRenewals(request);
}

export const GET = observeRoute("GET /api/cron/memberships-renew", handleGET);

export const POST = observeRoute("POST /api/cron/memberships-renew", handlePOST);
