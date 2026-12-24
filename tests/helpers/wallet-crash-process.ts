import { fork } from "node:child_process";
import { resolve } from "node:path";
import { localPerformanceDatabase } from "../../scripts/performance-baseline-utils";
export async function killWalletAfterDispatch(input: {
  issuer: string;
  classId: string;
  id: string;
  cron?: boolean;
}) {
  localPerformanceDatabase(process.env.DATABASE_URL, process.env.DEMO_SEED_CONFIRM);
  const child = fork(resolve("tests/helpers/wallet-crash-child.ts"), [], {
    execArgv: ["--import", "tsx"],
    env: { ...process.env, NODE_ENV: "production" },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  return new Promise<{ id: string; state: string; balance: number }>((resolve, reject) => {
    let dispatched: { id: string; state: string; balance: number } | undefined;
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
    }, 15000);
    child.once("message", (message) => {
      dispatched = message as typeof dispatched;
      child.kill("SIGKILL");
    });
    child.once("error", () => {
      clearTimeout(timeout);
      reject(new Error("Wallet crash child failed to launch"));
    });
    child.once("exit", (_code, signal) => {
      clearTimeout(timeout);
      if (signal === "SIGKILL" && dispatched) resolve(dispatched);
      else reject(new Error("Wallet crash child did not dispatch and die"));
    });
    child.send(input);
  });
}
