import { z } from "zod";
import { PaymentReconciliationError } from "./payment-errors";

type Rollout = "TENANT_PAYMENT_ACCOUNTS" | "REFUND_EXECUTION";
/** Require an explicit scope when enabling a financial feature. Missing/invalid pilot
 * configuration is an error, not a reason to silently use the global provider. */
export function financialRolloutEnabled(feature: Rollout, tenantId?: string): boolean {
  if (process.env[feature + "_ENABLED"] !== "true") return false;
  if (!tenantId || !z.string().uuid().safeParse(tenantId).success)
    throw new PaymentReconciliationError("Falta ámbito de barbería", 403);
  const mode = process.env[feature + "_ROLLOUT"];
  if (mode === "all") return true;
  if (mode === "pilot") {
    const ids = (process.env[feature + "_PILOT_IDS"] ?? "").split(",").map((x) => x.trim());
    if (ids.length && ids.every((x) => z.string().uuid().safeParse(x).success))
      return ids.some((x) => x.toLowerCase() === tenantId.toLowerCase());
  }
  throw new PaymentReconciliationError("Configura el alcance de activación financiera", 503);
}
export const tenantAccountRollout = (tenantId?: string) =>
  financialRolloutEnabled("TENANT_PAYMENT_ACCOUNTS", tenantId);
export const refundExecutionRollout = (tenantId?: string) =>
  process.env.PAYMENTS_MODE === "live" && financialRolloutEnabled("REFUND_EXECUTION", tenantId);
