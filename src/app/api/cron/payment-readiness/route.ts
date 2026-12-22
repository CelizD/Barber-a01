import { observeRoute } from "@/lib/observability/route";
import { withCronJob } from "@/lib/cron/store";
import { settleAll } from "@/lib/cron/coordinator";
import { NextResponse } from "next/server";
import { verifyCronAuthorization } from "@/lib/security/cron";
import { runWebhookQueue } from "@/modules/payments/webhook-queue";
import { runAccountMonitor } from "@/modules/payments/account-health";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
async function run(request: Request) {
  // This financially sensitive job must be explicitly authenticated even in development.
  if (!process.env.CRON_SECRET?.trim())
    return NextResponse.json({ error: "CRON_SECRET requerido" }, { status: 503 });
  const err = verifyCronAuthorization(request);
  if (err) return err;
  try {
    const locked = await withCronJob("payment-readiness", async () => {
      const [webhooks, accounts] = await settleAll([
        runWebhookQueue(),
        runAccountMonitor(),
      ] as const);
      return { webhooks, accounts };
    });
    return NextResponse.json(
      locked.acquired ? { ok: true, ...locked.result } : { ok: true, skipped: locked.reason },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json({ error: "No se completó el mantenimiento" }, { status: 503 });
  }
}
export const GET = observeRoute("GET /api/cron/payment-readiness", run);
export const POST = observeRoute("POST /api/cron/payment-readiness", run);
