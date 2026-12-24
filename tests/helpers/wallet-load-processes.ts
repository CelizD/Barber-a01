import { fork } from "node:child_process";
import { resolve } from "node:path";
import type { WalletChildRequest, WalletChildResult } from "./wallet-load-child";
import { localPerformanceDatabase } from "../../scripts/performance-baseline-utils";
export async function runWalletChildren(
  requests: WalletChildRequest[],
): Promise<WalletChildResult[]> {
  localPerformanceDatabase(process.env.DATABASE_URL, process.env.DEMO_SEED_CONFIRM);
  const children = requests.map((request) => {
    const child = fork(resolve("tests/helpers/wallet-load-child.ts"), [], {
      execArgv: ["--import", "tsx"],
      env: { ...process.env, NODE_ENV: "production" },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const done = new Promise<WalletChildResult>((resolve, reject) => {
      let result: WalletChildResult | undefined;
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("Wallet child timed out"));
      }, 30000);
      child.once("message", (m) => {
        result = m as WalletChildResult;
      });
      child.once("error", () => {
        clearTimeout(timer);
        reject(new Error("Wallet child startup failed"));
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        if (code === 0 && result) resolve(result);
        else reject(new Error("Wallet child failed"));
      });
      child.send(request);
    });
    return { child, done };
  });
  try {
    return await Promise.all(children.map((c) => c.done));
  } finally {
    for (const { child } of children) if (child.exitCode === null) child.kill();
    await Promise.allSettled(children.map((c) => c.done));
  }
}
