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
    const [webhooks, accounts] = await Promise.all([runWebhookQueue(), runAccountMonitor()]);
    return NextResponse.json(
      { ok: true, webhooks, accounts },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json({ error: "No se completó el mantenimiento" }, { status: 503 });
  }
}
export const GET = run;
export const POST = run;
