// Offline planning arithmetic only; no provider, database, pricing lookup or
// configuration change. These are versioned direct-cron limits, not Google quotas.
export const WALLET_DIRECT_CRON = {
  invocationsPerDay: 48,
  maxJobsPerInvocation: 3,
  maxTransportSecondsPerJob: 12,
  maxHttpRequestsPerJob: 7,
} as const;
export type WalletCapacityInput = {
  completedInvocations: number;
  routine: number;
  changes: number;
  retries: number;
  headroomPercent: number;
  backlog: number;
};
export function planWalletCapacity(input: WalletCapacityInput) {
  for (const value of [
    input.completedInvocations,
    input.routine,
    input.changes,
    input.retries,
    input.headroomPercent,
    input.backlog,
  ])
    if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000)
      throw new Error("INVALID_CAPACITY_INPUT");
  if (
    input.completedInvocations > WALLET_DIRECT_CRON.invocationsPerDay ||
    input.headroomPercent >= 100
  )
    throw new Error("INVALID_CAPACITY_INPUT");
  const gross = input.completedInvocations * WALLET_DIRECT_CRON.maxJobsPerInvocation;
  const planningCeiling = Math.floor((gross * (100 - input.headroomPercent)) / 100);
  const dailyDemand = input.routine + input.changes + input.retries;
  const margin = planningCeiling - dailyDemand;
  return {
    gross,
    planningCeiling,
    dailyDemand,
    margin,
    backlog: input.backlog,
    projectedBacklogAfterDay: Math.max(0, input.backlog - margin),
    daysToDrainAtPlanningCeiling:
      input.backlog === 0 ? 0 : margin > 0 ? Math.ceil(input.backlog / margin) : null,
    withinPlanningCeiling: dailyDemand <= planningCeiling && (input.backlog === 0 || margin > 0),
    maxTransportSecondsAtGross: gross * WALLET_DIRECT_CRON.maxTransportSecondsPerJob,
    maxHttpRequestsAtGross: gross * WALLET_DIRECT_CRON.maxHttpRequestsPerJob,
  };
}
