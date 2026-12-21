import { NextResponse } from "next/server";
import { verifyCronAuthorization, withCronAdvisoryLock } from "@/lib/security/cron";
import { runBookingProductMaintenance } from "@/modules/booking/product-checkout";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
async function run(req: Request) {
  if (!process.env.CRON_SECRET?.trim()) return NextResponse.json({ error: "CRON_SECRET requerido" }, { status: 503 });
  const error = verifyCronAuthorization(req);
  if (error) return error;
  if (process.env.BOOKING_PRODUCT_MAINTENANCE_ENABLED !== "true") return NextResponse.json({ ok: true, skipped: "booking_product_maintenance_disabled" });
  const result = await withCronAdvisoryLock(700105, runBookingProductMaintenance);
  return NextResponse.json(result.acquired ? { ok: true, result: result.result } : { ok: true, skipped: "already_running" }, { headers: { "Cache-Control": "no-store" } });
}
export const GET = run;
export const POST = run;
