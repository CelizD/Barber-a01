import { expect, it } from "vitest";
import { normalizeRedemptionCode } from "@/modules/loyalty/qr";
it("accepts only opaque reward and coupon QR codes, including keyboard reader whitespace", () => {
  const reward = "BT-" + "ab".repeat(24),
    coupon = "BC-" + "12".repeat(24);
  expect(normalizeRedemptionCode(" " + reward + "\n")).toBe(reward);
  expect(normalizeRedemptionCode(coupon)).toBe(coupon);
  for (const v of [
    "BARBERTHEUS-CARD:fake",
    "https://example.invalid/" + reward,
    reward + "x",
    reward + "\n" + coupon,
    "BT-" + "G".repeat(48),
    "",
  ])
    expect(normalizeRedemptionCode(v)).toBeNull();
});
