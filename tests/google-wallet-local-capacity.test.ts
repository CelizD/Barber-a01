import { expect, it } from "vitest";
import {
  WalletGuardGate,
  WalletGuardUnavailableError,
  WalletWorkerGate,
} from "@/modules/loyalty/google-wallet-local-capacity";
const latch = () => {
  let release!: () => void;
  const promise = new Promise<void>((r) => {
    release = r;
  });
  return { promise, release };
};
it("serializes a busy issuer before acquiring DB work, serves independent keys and prioritizes release", async () => {
  const gate = new WalletGuardGate(2, 2, 1000),
    hold = latch(),
    entered = latch();
  const order: string[] = [];
  const first = gate.run("a", async () => {
    entered.release();
    await hold.promise;
  });
  await entered.promise;
  const queued = gate.run("a", async () => {
    order.push("admission");
  });
  const queued2 = gate.run("a", async () => {
    order.push("admission2");
  });
  await expect(
    gate.run("a", async () => {
      throw new Error("never called");
    }),
  ).rejects.toBeInstanceOf(WalletGuardUnavailableError);
  const finish = gate.run(
    "a",
    async () => {
      order.push("finish");
    },
    true,
  );
  try {
    await gate.run("b", async () => {
      order.push("other issuer");
    });
  } finally {
    hold.release();
    await Promise.all([first, queued, queued2, finish]);
  }
  expect(order).toEqual(["other issuer", "finish", "admission", "admission2"]);
});
it("expires queued work without executing it; releases on failure and deduplicates worker release", async () => {
  const gate = new WalletGuardGate(1, 2, 25),
    hold = latch();
  const first = gate.run("a", () => hold.promise);
  try {
    await expect(
      gate.run("a", async () => {
        throw new Error("never called");
      }),
    ).rejects.toBeInstanceOf(WalletGuardUnavailableError);
  } finally {
    hold.release();
    await first;
  }
  await expect(
    gate.run("a", async () => {
      throw new Error("failure");
    }),
  ).rejects.toThrow("failure");
  await expect(gate.run("a", async () => 42)).resolves.toBe(42);
  const worker = new WalletWorkerGate(2),
    issue = worker.enter("issue")!;
  expect(worker.enter("issue")).toBeNull();
  const reconciliation = worker.enter("worker")!;
  expect(worker.enter("worker")).toBeNull();
  issue();
  issue();
  const replacement = worker.enter("issue")!;
  expect(worker.enter("worker")).toBeNull();
  reconciliation();
  replacement();
  expect(worker.enter("worker")).not.toBeNull();
});
