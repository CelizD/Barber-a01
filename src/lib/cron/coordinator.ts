export const cronKeys = [
  "reminders",
  "memberships-renew",
  "google-wallet",
  "apple-wallet",
  "loyalty-campaigns",
  "payment-readiness",
  "booking-products",
  "saas-billing",
  "stripe-billing-notices",
  "support-sla",
] as const;
export type CronKey = (typeof cronKeys)[number];
export type FinishedStatus = "SUCCEEDED" | "FAILED" | "DEGRADED" | "SKIPPED";
export type BusyReason = "already_running" | "stale_requires_review";
export type CronOutcome<T> =
  { acquired: true; result: T } | { acquired: false; reason: BusyReason };

export interface CronStore {
  claim(key: CronKey): Promise<{ id: string } | { reason: BusyReason }>;
  finish(id: string, status: FinishedStatus): Promise<void>;
}

// Only store coarse operational outcomes; never persist arbitrary provider data.
export function classifyResult(result: unknown): FinishedStatus {
  if (!result || typeof result !== "object") return "SUCCEEDED";
  const value = result as Record<string, unknown>;
  if (value.error) return "FAILED";
  if (value.degraded === true || (typeof value.failed === "number" && value.failed > 0))
    return "DEGRADED";
  if (value.disabled === true || value.skipped === "stale_requires_review") {
    return value.disabled === true ? "SKIPPED" : "DEGRADED";
  }
  if (typeof value.skipped === "string") return "SKIPPED";
  const children = Object.values(value).filter(
    (v) => v && typeof v === "object" && !Array.isArray(v),
  );
  if (children.some((v) => ["FAILED", "DEGRADED"].includes(classifyResult(v)))) return "DEGRADED";
  return "SUCCEEDED";
}

export async function coordinate<T>(
  store: CronStore,
  key: CronKey,
  fn: () => Promise<T>,
): Promise<CronOutcome<T>> {
  const claim = await store.claim(key);
  if ("reason" in claim) return { acquired: false, reason: claim.reason };
  let result: T;
  try {
    result = await fn();
  } catch (error) {
    // A finish failure leaves the durable claim blocked. Never rerun the callback.
    await store.finish(claim.id, "FAILED");
    throw error;
  }
  await store.finish(claim.id, classifyResult(result));
  return { acquired: true, result };
}

/** Wait for every started operation before releasing the parent job. */
export async function settleAll<T extends readonly unknown[]>(promises: {
  [K in keyof T]: Promise<T[K]>;
}): Promise<T> {
  const settled = await Promise.allSettled(promises);
  if (settled.some((v) => v.status === "rejected")) throw new Error("CRON_SUBTASK_FAILED");
  return settled.map((v) => (v as PromiseFulfilledResult<unknown>).value) as unknown as T;
}
