import { sql } from "drizzle-orm";
import { db } from "@/db";
import { WalletGuardUnavailableError } from "./google-wallet-local-capacity";

// No automatic override. A missing schema or marker, a restore-drill database
// name, or a quarantined copy denies transport before a provider is called.
export async function requireWalletRecoveryAllowed() {
  try {
    const r =
      await db.execute(sql`SELECT (NOT blocked AND current_database() !~ '^barber_restore_' AND current_setting('transaction_read_only')='off') AS allowed
      FROM public.loyalty_google_restore_quarantine WHERE singleton`);
    if (r.rows.length === 1 && r.rows[0].allowed === true) return;
  } catch {
    // Fail closed on a missing migration or inaccessible database.
  }
  throw new WalletGuardUnavailableError();
}
