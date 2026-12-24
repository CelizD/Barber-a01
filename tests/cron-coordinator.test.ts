import { describe, expect, it } from "vitest";
import {
  classifyResult,
  coordinate,
  settleAll,
  type CronStore,
  type CronKey,
  type FinishedStatus,
} from "@/lib/cron/coordinator";

function fake() {
  const active = new Map<CronKey, string>();
  const finished: FinishedStatus[] = [];
  let next = 0;
  const store: CronStore = {
    async claim(key) {
      if (active.has(key)) return { reason: "already_running" };
      const id = String(++next);
      active.set(key, id);
      return { id };
    },
    async finish(id, status) {
      for (const [key, value] of active) if (value === id) active.delete(key);
      finished.push(status);
    },
  };
  return { store, finished };
}
describe("F02.09 durable cron coordination", () => {
  it("excludes simultaneous executions of the same job but allows unrelated jobs", async () => {
    const { store, finished } = fake();
    let release!: () => void;
    const pending = coordinate(
      store,
      "google-wallet",
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    await Promise.resolve();
    expect(
      await coordinate(store, "google-wallet", async () => {
        throw new Error("must not run");
      }),
    ).toEqual({ acquired: false, reason: "already_running" });
    expect(await coordinate(store, "memberships-renew", async () => 1)).toEqual({
      acquired: true,
      result: 1,
    });
    release();
    await pending;
    expect(finished).toEqual(["SUCCEEDED", "SUCCEEDED"]);
  });
  it("holds the job until every started child settles, even after early failure", async () => {
    const { store, finished } = fake();
    let release!: () => void;
    const slow = new Promise<void>((r) => {
      release = r;
    });
    const pending = coordinate(store, "reminders", () =>
      settleAll([Promise.reject(new Error("provider")), slow] as const),
    );
    const failure = expect(pending).rejects.toThrow("CRON_SUBTASK_FAILED");
    await Promise.resolve();
    expect(await coordinate(store, "reminders", async () => 1)).toMatchObject({ acquired: false });
    expect(finished).toEqual([]);
    release();
    await failure;
    expect(finished).toEqual(["FAILED"]);
  });
  it("never executes a stale claimed job or retries after failed acknowledgement", async () => {
    let calls = 0;
    const stale: CronStore = {
      claim: async () => ({ reason: "stale_requires_review" }),
      finish: async () => {},
    };
    expect(await coordinate(stale, "payment-readiness", async () => ++calls)).toEqual({
      acquired: false,
      reason: "stale_requires_review",
    });
    const { store } = fake();
    store.finish = async () => {
      throw new Error("ack failed");
    };
    await expect(coordinate(store, "payment-readiness", async () => ++calls)).rejects.toThrow(
      "ack failed",
    );
    expect(await coordinate(store, "payment-readiness", async () => ++calls)).toMatchObject({
      acquired: false,
    });
    expect(calls).toBe(1);
  });
  it("classifies safe failure states without recording provider details", () => {
    expect(classifyResult({ error: "secret" })).toBe("FAILED");
    expect(classifyResult({ degraded: true, retried: 1, failed: 0 })).toBe("DEGRADED");
    expect(classifyResult({ googleWallet: { degraded: true, retried: 1 } })).toBe("DEGRADED");
    expect(classifyResult({ accounts: { failed: 1 } })).toBe("DEGRADED");
    expect(classifyResult({ disabled: true })).toBe("SKIPPED");
    expect(classifyResult({ googleWallet: { skipped: "stale_requires_review" } })).toBe("DEGRADED");
  });
});
