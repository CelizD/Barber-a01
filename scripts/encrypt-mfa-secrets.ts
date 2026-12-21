// Run once from a trusted server with the SAME encryption key as the application.
// No plaintext or ciphertext is logged. The migration locks each batch and is resumable.
import { db, pool } from "@/db";
import { users } from "@/db/schema";
import { and, eq, gt, isNotNull, like, notLike } from "drizzle-orm";
import { openTotpSecret, sealTotpSecret } from "@/lib/auth/totp-storage";
async function main() {
  if (!process.env.ENCRYPTION_KEY || process.env.ENCRYPTION_KEY.trim().length < 32)
    throw Error("ENCRYPTION_KEY required");
  if (process.env.MFA_REQUIRE_ENCRYPTED === "true")
    throw Error("Disable strict mode during migration");
  // Detect a mismatched key before touching any plaintext where an encrypted sample exists.
  let cursor: string | undefined;
  for (;;) {
    const rows = await db
      .select({ id: users.id, secret: users.totpSecret })
      .from(users)
      .where(and(like(users.totpSecret, "mfa:v1:%"), cursor ? gt(users.id, cursor) : undefined))
      .orderBy(users.id)
      .limit(100);
    for (const row of rows) openTotpSecret(row.secret!, row.id);
    if (rows.length < 100) break;
    cursor = rows[rows.length - 1].id;
  }
  let count = 0;
  for (;;) {
    const n = await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: users.id, secret: users.totpSecret })
        .from(users)
        .where(and(isNotNull(users.totpSecret), notLike(users.totpSecret, "mfa:v1:%")))
        .limit(100)
        .for("update");
      for (const r of rows)
        await tx
          .update(users)
          .set({ totpSecret: sealTotpSecret(openTotpSecret(r.secret!, r.id), r.id) })
          .where(eq(users.id, r.id));
      return rows.length;
    });
    count += n;
    if (!n) break;
  }
  console.log("MFA legacy secrets encrypted:", count);
}
main()
  .catch(() => {
    console.error("MFA migration stopped; check key and legacy secret formats.");
    process.exitCode = 1;
  })
  .finally(() => pool.end());
