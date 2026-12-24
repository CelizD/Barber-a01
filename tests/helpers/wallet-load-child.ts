// Invoked only by opt-in local tests. No real transport or provider credentials.
import { localPerformanceDatabase } from "../../scripts/performance-baseline-utils";
export type WalletChildRequest =
  | { mode: "admission"; issuer: string; tenants: string[]; offset: number }
  | { mode: "queue"; issuer: string; classId: string };
export type WalletChildResult = {
  pid: number;
  poolMax: number;
  admitted: number;
  denied: number;
  unexpected: number;
  successes: { id: string; state: string; balance: number; startedAt: number; endedAt: number }[];
  busy: number;
};
async function main() {
  localPerformanceDatabase(process.env.DATABASE_URL, process.env.DEMO_SEED_CONFIRM);
  const { pool } = await import("@/db");
  const { reserveWalletIssuance, WalletAdmissionError } =
    await import("@/modules/loyalty/google-wallet-guard");
  const { processGoogleWalletJobs } = await import("@/modules/loyalty/google-wallet");
  process.once("message", async (input: WalletChildRequest) => {
    const result: WalletChildResult = {
      pid: process.pid,
      poolMax: pool.options.max ?? 0,
      admitted: 0,
      denied: 0,
      unexpected: 0,
      successes: [],
      busy: 0,
    };
    try {
      if (input.mode === "admission") {
        let next = 0;
        await Promise.all(
          Array.from({ length: 8 }, async () => {
            while (next < 100) {
              const i = next++ + input.offset;
              try {
                await reserveWalletIssuance(input.issuer, input.tenants[i % input.tenants.length]);
                result.admitted++;
              } catch (e) {
                if (e instanceof WalletAdmissionError) result.denied++;
                else result.unexpected++;
              }
            }
          }),
        );
      } else {
        const c = {
          issuer: input.issuer,
          classId: input.classId,
          email: "fixture@example.invalid",
          key: "unused",
          url: "https://example.invalid",
        };
        const provider = {
          sync: async (id: string, state: { state: string; balance: number }) => {
            const startedAt = Date.now();
            await new Promise((r) => setTimeout(r, 20));
            result.successes.push({
              id,
              state: state.state,
              balance: state.balance,
              startedAt,
              endedAt: Date.now(),
            });
          },
        };
        for (let i = 0; i < 16; i++) {
          const batches = await Promise.all(
            Array.from({ length: 3 }, () =>
              processGoogleWalletJobs(c, provider, 3, undefined, "worker"),
            ),
          );
          for (const b of batches) {
            if (b.deferred === "TRANSPORT_BUSY") result.busy++;
            result.unexpected += b.retried + b.failed;
          }
          await new Promise((r) => setTimeout(r, 15));
        }
      }
    } catch {
      result.unexpected++;
    } finally {
      await pool.end();
      process.send!(result, () => process.exit(0));
    }
  });
}
void main().catch(() => process.exit(1));
