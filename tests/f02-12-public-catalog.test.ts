import { afterEach, describe, expect, it, vi } from "vitest";
import { getPublicCatalog } from "@/modules/billing/public-catalog";

const query = vi.hoisted(() => ({ plans: vi.fn(), settings: vi.fn() }));
vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: query.plans,
          limit: query.settings,
        }),
      }),
    }),
  },
}));

afterEach(() => vi.resetAllMocks());

describe("Public pricing and signup availability", () => {
  it("uses the live catalog and configured trial without substituting a price", async () => {
    const plans = [{ id: "plan-1", priceCents: 29900 }];
    query.plans.mockResolvedValue(plans);
    query.settings.mockResolvedValue([{ defaultTrialDays: 14, defaultLocale: "es-MX" }]);
    expect(await getPublicCatalog()).toEqual({
      available: true,
      plans,
      trialDays: 14,
      locale: "es-MX",
    });
  });
  it("closes signup when the catalog is empty", async () => {
    query.plans.mockResolvedValue([]);
    query.settings.mockResolvedValue([]);
    expect(await getPublicCatalog()).toEqual({
      available: false,
      plans: [],
      trialDays: null,
      locale: null,
    });
  });
  it.each(["plans", "settings"] as const)(
    "closes signup when %s cannot be read",
    async (failed) => {
      query.plans.mockResolvedValue([{ id: "plan-1" }]);
      query.settings.mockResolvedValue([{ defaultTrialDays: 7 }]);
      query[failed].mockRejectedValue(new Error("database unavailable"));
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(await getPublicCatalog()).toEqual({
          available: false,
          plans: [],
          trialDays: null,
          locale: null,
        });
        expect(spy).toHaveBeenCalledWith("[public-catalog] Database catalog unavailable");
      } finally {
        spy.mockRestore();
      }
    },
  );
});
