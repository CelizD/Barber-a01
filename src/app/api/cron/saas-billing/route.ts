import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { verifyCronAuthorization } from "@/lib/security/cron";
import { withCronJob } from "@/lib/cron/store";
import { runSaasBilling } from "@/modules/billing/lifecycle";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
async function handlePOST(request: Request) {
  if (!process.env.CRON_SECRET?.trim())
    return NextResponse.json({ error: "CRON_SECRET requerido" }, { status: 503 });
  const denied = verifyCronAuthorization(request);
  if (denied) return denied;
  if (process.env.SAAS_BILLING_ENABLED !== "true")
    return NextResponse.json({ ok: true, skipped: "disabled" });
  try {
    const job = await withCronJob("saas-billing", runSaasBilling);
    return NextResponse.json(job.acquired ? job.result : { skipped: job.reason }, {
      status: job.acquired && job.result.failed > 0 ? 503 : 200,
    });
  } catch {
    return NextResponse.json({ error: "SAAS_BILLING_FAILED" }, { status: 503 });
  }
}
export const GET = observeRoute("GET /api/cron/saas-billing", handlePOST);

export const POST = observeRoute("POST /api/cron/saas-billing", handlePOST);
