import { readBoundedText, RequestBodyError } from "@/lib/security/bounded-body";
import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { verifyStripeWebhookSignature } from "@/lib/integrations/payments";
import { handleStripeBillingEvent, isStripeBillingEnabled } from "@/modules/billing/stripe-billing";
async function handlePOST(request: Request) {
  if (!isStripeBillingEnabled()) return NextResponse.json({ error: "disabled" }, { status: 503 });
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
      process.env.SAAS_STRIPE_BILLING_WEBHOOK_SECRET ?? "",
    )
  )
    return NextResponse.json({ error: "Firma inválida" }, { status: 401 });
  try {
    const e = JSON.parse(raw);
    if (e.livemode !== false || e.account) return NextResponse.json({ ignored: true });
    return NextResponse.json(
      await handleStripeBillingEvent({
        id: e.id,
        type: e.type,
        created: e.created,
        object: e.data.object,
      }),
    );
  } catch {
    return NextResponse.json({ error: "STRIPE_BILLING_REVIEW_REQUIRED" }, { status: 503 });
  }
}

export const POST = observeRoute("POST /api/webhooks/stripe-billing", handlePOST);
