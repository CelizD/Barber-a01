import { observeRoute } from "@/lib/observability/route";
import { withCronJob } from "@/lib/cron/store";
import { NextResponse } from "next/server";
import { verifyCronAuthorization } from "@/lib/security/cron";
import { runBookingProductMaintenance } from "@/modules/booking/product-checkout";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
async function run(req: Request) {
  if (!process.env.CRON_SECRET?.trim())
    return NextResponse.json({ error: "CRON_SECRET requerido" }, { status: 503 });
  const error = verifyCronAuthorization(req);
  if (error) return error;
  if (process.env.BOOKING_PRODUCT_MAINTENANCE_ENABLED !== "true")
    return NextResponse.json({ ok: true, skipped: "booking_product_maintenance_disabled" });
  const result = await withCronJob("booking-products", runBookingProductMaintenance);
  return NextResponse.json(
    result.acquired ? { ok: true, result: result.result } : { ok: true, skipped: result.reason },
    { headers: { "Cache-Control": "no-store" } },
  );
}
export const GET = observeRoute("GET /api/cron/booking-products", run);
export const POST = observeRoute("POST /api/cron/booking-products", run);
