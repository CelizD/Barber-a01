import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { saasVouchers, users } from "@/db/schema";
import {
  consumeRecoveryCode,
  countRemainingRecoveryCodes,
  generateRecoveryCodesForUser,
} from "@/lib/auth/recovery-codes";
import { createSaasVouchersBatch, validateSaasVoucher } from "@/modules/staff/vouchers";

describe("Staff OS v2.0 Phase 1 — Recovery Codes & Vouchers Integration", () => {
  it("generates 8 single-use recovery codes and prevents reuse", async () => {
    const [admin] = await db
      .select()
      .from(users)
      .where(eq(users.email, "admin@vorantheus.com"))
      .limit(1);
    expect(admin).toBeTruthy();

    const codes = await generateRecoveryCodesForUser(admin!.id, 8);
    expect(codes).toHaveLength(8);
    expect(await countRemainingRecoveryCodes(admin!.id)).toBe(8);

    // First consumption succeeds
    expect(await consumeRecoveryCode(admin!.id, codes[0])).toBe(true);
    expect(await countRemainingRecoveryCodes(admin!.id)).toBe(7);

    // Second consumption of same code fails
    expect(await consumeRecoveryCode(admin!.id, codes[0])).toBe(false);
  });

  it("generates bulk SaaS vouchers and validates them properly", async () => {
    const [admin] = await db
      .select()
      .from(users)
      .where(eq(users.email, "admin@vorantheus.com"))
      .limit(1);
    expect(admin).toBeTruthy();

    const batch = await createSaasVouchersBatch({
      quantity: 5,
      prefix: "TESTGIFT",
      campaignName: "Vitest Campaign",
      type: "FREE_MONTHS",
      freeMonths: 2,
      planCode: "pro",
      maxRedemptions: 1,
      createdByUserId: admin!.id,
    });
    expect(batch).toHaveLength(5);

    const validCheck = await validateSaasVoucher({ code: batch[0].code, planCode: "pro" });
    expect(validCheck.valid).toBe(true);

    const wrongPlanCheck = await validateSaasVoucher({ code: batch[0].code, planCode: "starter" });
    expect(wrongPlanCheck.valid).toBe(false);

    // Cleanup test vouchers
    for (const v of batch) {
      await db.delete(saasVouchers).where(eq(saasVouchers.id, v.id));
    }
  });
});
