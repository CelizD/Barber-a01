// Disposable crash-injection subprocess. Parent kills it after simulated dispatch;
// real Google is never contacted and no actual credentials are accepted.
import { localPerformanceDatabase } from "../../scripts/performance-baseline-utils";
async function main() {
  localPerformanceDatabase(process.env.DATABASE_URL, process.env.DEMO_SEED_CONFIRM);
  const { processGoogleWalletJobs } = await import("@/modules/loyalty/google-wallet");
  const { pool } = await import("@/db");
  const { withCronJob } = await import("@/lib/cron/store");
  process.once(
    "message",
    async (input: { issuer: string; classId: string; id: string; cron?: boolean }) => {
      try {
        const work = () =>
          processGoogleWalletJobs(
            {
              issuer: input.issuer,
              classId: input.classId,
              email: "fixture@example.invalid",
              key: "unused",
              url: "https://example.invalid",
            },
            {
              sync: async (id, state) => {
                // Simulate an accepted side effect, then hold the open transaction
                // until the parent sends SIGKILL (no shutdown/finally in this child).
                process.send!({ id, state: state.state, balance: state.balance });
                await new Promise<void>(() => {});
              },
            },
            1,
            input.id,
            "worker",
          );
        if (input.cron) await withCronJob("google-wallet", work);
        else await work();
      } finally {
        await pool.end();
        process.exit(2);
      }
    },
  );
}
void main().catch(() => process.exit(1));
