import { expect, it } from "vitest";
import { planWalletCapacity, WALLET_DIRECT_CRON } from "../scripts/wallet-capacity-plan";
import { readFileSync } from "node:fs";
const input = {
  completedInvocations: 48,
  routine: 60,
  changes: 20,
  retries: 8,
  headroomPercent: 25,
  backlog: 40,
};
it("models the direct cron only and calculates a conservative clearance budget", () => {
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));
  expect(vercel.schedules["google-wallet-sync"].schedule).toContain("0,30 * * * *");
  expect(WALLET_DIRECT_CRON.invocationsPerDay * WALLET_DIRECT_CRON.maxJobsPerInvocation).toBe(144);
  expect(planWalletCapacity(input)).toMatchObject({
    gross: 144,
    planningCeiling: 108,
    dailyDemand: 88,
    margin: 20,
    projectedBacklogAfterDay: 20,
    daysToDrainAtPlanningCeiling: 2,
    withinPlanningCeiling: true,
    maxTransportSecondsAtGross: 1728,
    maxHttpRequestsAtGross: 1008,
  });
});
it("flags overload, missed invocations and no recovery margin without claiming real capacity", () => {
  expect(
    planWalletCapacity({
      ...input,
      completedInvocations: 43,
      routine: 100,
      changes: 25,
      retries: 10,
    }),
  ).toMatchObject({
    gross: 129,
    planningCeiling: 96,
    dailyDemand: 135,
    margin: -39,
    projectedBacklogAfterDay: 79,
    daysToDrainAtPlanningCeiling: null,
    withinPlanningCeiling: false,
  });
  expect(planWalletCapacity({ ...input, routine: 80 })).toMatchObject({
    margin: 0,
    daysToDrainAtPlanningCeiling: null,
    withinPlanningCeiling: false,
  });
  expect(planWalletCapacity({ ...input, completedInvocations: 0 })).toMatchObject({
    gross: 0,
    withinPlanningCeiling: false,
  });
  for (const invalid of [
    { completedInvocations: 49 },
    { headroomPercent: 100 },
    { routine: -1 },
    { changes: 0.5 },
    { retries: Infinity },
    { backlog: Number.MAX_SAFE_INTEGER },
  ])
    expect(() => planWalletCapacity({ ...input, ...invalid })).toThrow("INVALID_CAPACITY_INPUT");
});
