import { readBoundedText, RequestBodyError } from "@/lib/security/bounded-body";
import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { verifyStripeWebhookSignature } from "@/lib/integrations/payments";
import { acceptTestCheckout } from "@/modules/billing/lifecycle";
async function handlePOST(request: Request) {
  if (process.env.NODE_ENV === "production" || process.env.SAAS_STRIPE_TEST_ENABLED !== "true")
    return NextResponse.json({ error: "disabled" }, { status: 503 });
  let raw: string;
  try { raw = await readBoundedText(request, 1000000); }
  catch (error) {
    if (error instanceof RequestBodyError)
      return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
  if (
    !verifyStripeWebhookSignature(
      raw,
      request.headers.get("stripe-signature"),
      process.env.SAAS_STRIPE_TEST_WEBHOOK_SECRET ?? "",
    )
  )
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  try {
    const e = JSON.parse(raw);
    if (e.livemode !== false || e.account || e.type !== "checkout.session.completed")
      return NextResponse.json({ ignored: true });
    await acceptTestCheckout(e.data.object.id);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "SAAS_PAYMENT_REVIEW_REQUIRED" }, { status: 503 });
  }
}

export const POST = observeRoute("POST /api/webhooks/saas-billing", handlePOST);
