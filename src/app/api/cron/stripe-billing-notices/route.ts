import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { verifyCronAuthorization } from "@/lib/security/cron";
import { withCronJob } from "@/lib/cron/store";
import { isStripeBillingEnabled, refreshBillingNotices } from "@/modules/billing/stripe-billing";
async function handlePOST(request: Request) {
  if (!process.env.CRON_SECRET?.trim())
    return NextResponse.json({ error: "CRON_SECRET requerido" }, { status: 503 });
  const denied = verifyCronAuthorization(request);
  if (denied) return denied;
  if (!isStripeBillingEnabled()) return NextResponse.json({ skipped: "disabled" });
  try {
    return NextResponse.json(await withCronJob("stripe-billing-notices", refreshBillingNotices));
  } catch {
    return NextResponse.json({ error: "NOTICE_WORKER_FAILED" }, { status: 503 });
  }
}
export const GET = observeRoute("GET /api/cron/stripe-billing-notices", handlePOST);

export const POST = observeRoute("POST /api/cron/stripe-billing-notices", handlePOST);
