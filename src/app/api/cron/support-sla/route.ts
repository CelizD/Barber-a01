import { NextResponse } from "next/server";
import { verifyCronAuthorization } from "@/lib/security/cron";
import { escalateSupportSla } from "@/lib/support/sla";
import { withCronJob } from "@/lib/cron/store";
import { observeRoute } from "@/lib/observability/route";

export const dynamic = "force-dynamic";
async function handle(request: Request) {
  // Require a secret even in local mode, and do not schedule or activate by default.
  if (!process.env.CRON_SECRET?.trim()) return NextResponse.json({ error: "Cron no configurado" }, { status: 503 });
  const denied = verifyCronAuthorization(request);
  if (denied) return denied;
  if (process.env.SUPPORT_SLA_ENABLED !== "true") return NextResponse.json({ ok: true, skipped: "support_sla_disabled" });
  const run = await withCronJob("support-sla", escalateSupportSla);
  return run.acquired
    ? NextResponse.json({ ok: true, escalated: run.result })
    : NextResponse.json({ ok: true, skipped: run.reason });
}
export const POST = observeRoute("POST /api/cron/support-sla", handle);
