export const STRIPE_API_VERSION = "2024-06-20";
export function isIsolatedBillingDb(raw: string | undefined) {
  try {
    const url = new URL(raw ?? "");
    return (
      ["postgres:", "postgresql:"].includes(url.protocol) &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      /^\/barber_billing_test_[a-z0-9_]+$/.test(url.pathname) &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}
export function stripeBillingEnabled(env: Record<string, string | undefined>) {
  const key = env.SAAS_STRIPE_BILLING_TEST_KEY;
  const webhook = env.SAAS_STRIPE_BILLING_WEBHOOK_SECRET;
  return (
    ["development", "test"].includes(env.NODE_ENV ?? "") &&
    !env.VERCEL &&
    !env.VERCEL_ENV &&
    !env.VERCEL_TARGET_ENV &&
    ![env.STRIPE_SECRET_KEY, env.SAAS_STRIPE_TEST_SECRET_KEY].some(
      (other) => !!other && other === key,
    ) &&
    ![
      env.STRIPE_WEBHOOK_SECRET,
      env.STRIPE_CONNECT_WEBHOOK_SECRET,
      env.SAAS_STRIPE_TEST_WEBHOOK_SECRET,
    ].some((other) => !!other && other === webhook) &&
    env.SAAS_STRIPE_BILLING_TEST_ENABLED === "true" &&
    /^sk_test_[A-Za-z0-9_]+$/.test(key ?? "") &&
    /^whsec_[A-Za-z0-9_]+$/.test(webhook ?? "") &&
    isIsolatedBillingDb(env.DATABASE_URL)
  );
}
export function safeStripeUrl(raw: unknown, hostname: string) {
  if (typeof raw !== "string") throw new Error("INVALID_PROVIDER_URL");
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    url.hostname !== hostname ||
    url.port ||
    url.username ||
    url.password
  )
    throw new Error("INVALID_PROVIDER_URL");
  return url.href;
}
export function eligibleTrial(end: Date, now: Date) {
  // Leave a buffer beyond Checkout's 48h minimum.
  return end.getTime() - now.getTime() >= 49 * 3600000;
}
export function validPeriod(start: number, end: number) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= 0 || end <= start)
    throw new Error("INVALID_PROVIDER_PERIOD");
  const dates = { start: new Date(start * 1000), end: new Date(end * 1000) };
  if (!Number.isFinite(dates.start.getTime()) || !Number.isFinite(dates.end.getTime()))
    throw new Error("INVALID_PROVIDER_PERIOD");
  return dates;
}
export function invoiceMatches(input: {
  amount: number;
  currency: string;
  expectedAmount: number;
  expectedCurrency: string;
  paid: number;
  due: number;
  paidStatus: boolean;
  intent: unknown;
}) {
  return (
    [input.amount, input.expectedAmount, input.paid, input.due].every(
      (amount) => Number.isSafeInteger(amount) && amount >= 0,
    ) &&
    input.paid <= input.due &&
    input.amount === input.expectedAmount &&
    input.currency === input.expectedCurrency.toLowerCase() &&
    input.due === input.expectedAmount &&
    (!input.paidStatus ||
      (input.paid === input.expectedAmount &&
        typeof input.intent === "string" &&
        /^pi_[A-Za-z0-9_]+$/.test(input.intent)))
  );
}
