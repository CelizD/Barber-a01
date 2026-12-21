import { NextResponse } from "next/server";
import { limitPublicMutation } from "@/lib/security/public-rate-limit";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasPlans } from "@/db/schema";
import { validateSaasVoucher } from "@/modules/staff/vouchers";
import { applyVoucherToQuote, calculateCycleQuote } from "@/modules/billing/pricing";

const schema = z.object({
  code: z.string().min(3).max(64),
  planCode: z.string().min(1).max(40).optional(),
  billingCycle: z.enum(["MONTHLY", "SEMIANNUAL", "ANNUAL"]).default("MONTHLY"),
});

export async function POST(request: Request) {
  try {
    const limited = await limitPublicMutation(request, "voucher", 40);
    if (limited) return limited;
    const body = await request.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Código inválido." }, { status: 400 });
    }

    const result = await validateSaasVoucher({
      code: parsed.data.code,
      planCode: parsed.data.planCode ?? null,
    });
    if (!result.valid) {
      return NextResponse.json({ error: result.error }, { status: 404 });
    }

    let benefitSummary = "Beneficio aplicado";
    let finalTotalCents: number | null = null;
    let extraFreeDays = 0;

    if (parsed.data.planCode) {
      const [plan] = await db
        .select()
        .from(saasPlans)
        .where(and(eq(saasPlans.code, parsed.data.planCode), eq(saasPlans.signupAvailable, true)))
        .limit(1);
      if (!plan) return NextResponse.json({ error: "Plan no disponible." }, { status: 404 });
      {
        const quote = calculateCycleQuote(plan.priceCents, parsed.data.billingCycle);
        const applied = applyVoucherToQuote(quote, result.voucher);
        benefitSummary = applied.summary;
        finalTotalCents = applied.finalTotalCents;
        extraFreeDays = applied.extraFreeDays;
      }
    } else if (result.voucher.type === "FREE_MONTHS") {
      benefitSummary = `${result.voucher.freeMonths} ${result.voucher.freeMonths === 1 ? "mes gratis" : "meses gratis"}`;
      extraFreeDays = result.voucher.freeMonths * 30;
    } else if (result.voucher.type === "PERCENT_DISCOUNT") {
      benefitSummary = `${result.voucher.discountPercent}% de descuento`;
    }

    return NextResponse.json({
      valid: true,
      code: result.voucher.code,
      type: result.voucher.type,
      freeMonths: result.voucher.freeMonths,
      discountPercent: result.voucher.discountPercent,
      planCode: result.voucher.planCode,
      benefitSummary,
      finalTotalCents,
      extraFreeDays,
    });
  } catch {
    return NextResponse.json({ error: "Error validando el código." }, { status: 500 });
  }
}
