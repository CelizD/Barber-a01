import { randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { userRecoveryCodes } from "@/db/schema";
import type { SessionTx } from "./session";
import { hashPassword, verifyPassword } from "./password";

import { RECOVERY_ALPHABET as ALPHABET, normalizeRecoveryCode } from "./recovery-code-format";

function generateSingleCode(): string {
  const bytes = randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i += 1) {
    out += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return `${out.slice(0, 4)}-${out.slice(4, 8)}`;
}

export async function generateRecoveryCodesForUser(userId: string, count = 8): Promise<string[]> {
  return db.transaction(tx => generateRecoveryCodesInTx(tx, userId, count));
}

export async function generateRecoveryCodesInTx(tx: SessionTx, userId: string, count = 8): Promise<string[]> {
  if (!Number.isInteger(count) || count < 1 || count > 32) throw new RangeError("Invalid recovery code count");
  const unique = new Set<string>();
  while (unique.size < count) unique.add(generateSingleCode());
  const plainCodes = [...unique];

  await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, userId));
    await tx.insert(userRecoveryCodes).values(
      plainCodes.map((code) => ({
        userId,
        codeHash: hashPassword(code.replace(/-/g, "").toUpperCase()),
      })),
    );

  return plainCodes;
}

export async function countRemainingRecoveryCodes(userId: string): Promise<number> {
  const rows = await db
    .select({ id: userRecoveryCodes.id })
    .from(userRecoveryCodes)
    .where(and(eq(userRecoveryCodes.userId, userId), isNull(userRecoveryCodes.usedAt)));
  return rows.length;
}

export async function consumeRecoveryCode(userId: string, rawCode: string): Promise<boolean> {
  return db.transaction(tx => consumeRecoveryCodeInTx(tx, userId, rawCode));
}

export async function consumeRecoveryCodeInTx(tx: SessionTx, userId: string, rawCode: string): Promise<boolean> {
  const normalized = normalizeRecoveryCode(rawCode);
  if (!normalized) return false;

  const unused = await tx
    .select()
    .from(userRecoveryCodes)
    .where(and(eq(userRecoveryCodes.userId, userId), isNull(userRecoveryCodes.usedAt)));

  for (const row of unused) {
    if (verifyPassword(normalized, row.codeHash)) {
      const [consumed] = await tx
        .update(userRecoveryCodes)
        .set({ usedAt: new Date() })
        .where(and(eq(userRecoveryCodes.id, row.id), isNull(userRecoveryCodes.usedAt)))
        .returning({ id: userRecoveryCodes.id });
      return !!consumed;
    }
  }

  return false;
}
