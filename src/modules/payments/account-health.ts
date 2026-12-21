import { and, eq, sql, gt } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { tenantPaymentAccounts, tenants, paymentOauthStates } from "@/db/schema";
import {
  accountMode,
  applicationId,
  openMPCredential,
  sealMPCredential,
  tenantAccountsEnabled,
  type Account,
} from "@/lib/integrations/provider-account-context";
import { accountApi, mpSecret, verifyMPIdentity, verifyStripeIdentity } from "./accounts";

const accounts = tenantPaymentAccounts;
const soon = 7 * 86400000;
export const accountHealthEnabled = () =>
  process.env.PAYMENT_ACCOUNT_MONITOR_ENABLED === "true" &&
  tenantAccountsEnabled() &&
  process.env.PAYMENTS_MODE === "live";

const sameVersion = (a: Account) =>
  and(
    eq(accounts.id, a.id),
    eq(accounts.credentialGeneration, a.credentialGeneration),
    eq(accounts.refreshState, a.refreshState),
  );

async function updateHealth(a: Account, values: Partial<typeof accounts.$inferInsert>) {
  return db
    .update(accounts)
    .set({ ...values, healthCheckedAt: new Date() })
    .where(sameVersion(a));
}
async function reconnect(a: Account) {
  await updateHealth(a, {
    refreshState: "RECONNECT",
    refreshStartedAt: null,
    ready: false,
    selected: false,
    healthStatus: "RECONNECT_REQUIRED",
  });
}

/** Rotate only from a committed one-shot reservation. Any uncertain response requires OAuth
 * reconnect, never repeating a possibly consumed refresh token. Historical IDs cannot change. */
export async function monitorPaymentAccount(id: string) {
  if (!accountHealthEnabled()) return "disabled";
  const [a] = await db.select().from(accounts).where(eq(accounts.id, id));
  if (!a || a.liveMode !== accountMode()) return "skipped";
  try {
    if (a.applicationId !== applicationId(a.provider)) throw Error();
  } catch {
    await updateHealth(a, { healthStatus: "CHECK_FAILED" });
    return "failed";
  }
  if (a.refreshState === "IN_FLIGHT") {
    if (a.refreshStartedAt && a.refreshStartedAt <= new Date(Date.now() - 120000)) {
      await reconnect(a);
      return "reconnect";
    }
    return "busy";
  }
  if (a.refreshState === "RECONNECT") {
    await updateHealth(a, { healthStatus: "RECONNECT_REQUIRED" });
    return "reconnect";
  }
  if (a.provider === "stripe") {
    try {
      const ready = await verifyStripeIdentity(a.remoteAccountId, a.liveMode);
      // A periodic positive result must not undo a signed deauthorization/pause.
      await updateHealth(
        a,
        ready
          ? { healthStatus: "HEALTHY", verifiedAt: new Date() }
          : { healthStatus: "RECONNECT_REQUIRED", ready: false, selected: false },
      );
      return ready ? "healthy" : "reconnect";
    } catch {
      await updateHealth(a, { healthStatus: "CHECK_FAILED" });
      return "failed";
    }
  }
  let c: ReturnType<typeof openMPCredential>;
  try {
    c = openMPCredential(a);
  } catch {
    await reconnect(a);
    return "reconnect";
  }
  if (!a.expiresAt || a.expiresAt.getTime() <= Date.now() + soon) {
    if (!c.refreshToken) {
      // B8 tokens did not persist refresh_token. Preserve valid access until its expiry.
      await updateHealth(a, {
        healthStatus: "RECONNECT_REQUIRED",
        ...(!a.expiresAt || a.expiresAt.getTime() <= Date.now() + 60000
          ? { ready: false, selected: false }
          : {}),
      });
      return "reconnect";
    }
    const reservation = await db.transaction(async (tx) => {
      await tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.id, a.tenantId))
        .for("update");
      const [oauth] = await tx
        .select({ expiresAt: paymentOauthStates.expiresAt })
        .from(paymentOauthStates)
        .where(
          and(
            eq(paymentOauthStates.tenantId, a.tenantId),
            eq(paymentOauthStates.provider, "mercadopago"),
            gt(paymentOauthStates.expiresAt, new Date()),
          ),
        );
      if (oauth) return null;
      const [r] = await tx
        .update(accounts)
        .set({
          refreshState: "IN_FLIGHT",
          refreshStartedAt: new Date(),
          credentialGeneration: a.credentialGeneration + 1,
          healthStatus: "EXPIRING",
          healthCheckedAt: new Date(),
        })
        .where(sameVersion(a))
        .returning();
      return r;
    });
    if (!reservation) return "busy";
    try {
      const response = z
        .object({
          user_id: z
            .union([z.string().regex(/^\d{1,24}$/), z.number().int().positive().safe()])
            .transform(String),
          access_token: z.string().min(1).max(4096),
          refresh_token: z.string().min(1).max(4096),
          live_mode: z.boolean(),
          scope: z.string(),
          expires_in: z.number().int().min(120).max(31536000),
        })
        .parse(
          await accountApi(
            "https://api.mercadopago.com/oauth/token",
            {},
            {
              grant_type: "refresh_token",
              client_id: a.applicationId,
              client_secret: mpSecret(),
              refresh_token: c.refreshToken,
              ...(!a.liveMode ? { test_token: true } : {}),
            },
          ),
        );
      if (
        response.user_id !== a.remoteAccountId ||
        response.live_mode !== a.liveMode ||
        !["read", "write"].every((s) => response.scope.split(/\s+/).includes(s))
      )
        throw Error();
      await verifyMPIdentity(a.remoteAccountId, response.access_token);
      await updateHealth(reservation, {
        accessCiphertext: sealMPCredential(a, response.access_token, response.refresh_token),
        expiresAt: new Date(Date.now() + response.expires_in * 1000),
        refreshState: "IDLE",
        refreshStartedAt: null,
        healthStatus: "HEALTHY",
        verifiedAt: new Date(),
      });
      return "refreshed";
    } catch {
      await reconnect(reservation);
      return "reconnect";
    }
  }
  try {
    await verifyMPIdentity(a.remoteAccountId, c.token);
    await updateHealth(a, {
      healthStatus: c.refreshToken ? "HEALTHY" : "RECONNECT_REQUIRED",
      verifiedAt: new Date(),
    });
    return c.refreshToken ? "healthy" : "reconnect";
  } catch {
    await updateHealth(a, { healthStatus: "CHECK_FAILED" });
    return "failed";
  }
}
export async function runAccountMonitor(limit = 2) {
  if (!accountHealthEnabled()) return { checked: 0 };
  // Oldest first, limited per scheduled invocation to stay within serverless budget.
  const rows = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(
      and(
        eq(accounts.liveMode, accountMode()),
        sql`(${accounts.healthCheckedAt} is null or ${accounts.healthCheckedAt} < now() - interval '1 hour')`,
      ),
    )
    .orderBy(sql`${accounts.healthCheckedAt} asc nulls first`)
    .limit(Math.max(1, Math.min(5, limit)));
  const results = await Promise.all(
    rows.map(async (r) => {
      try {
        return await monitorPaymentAccount(r.id);
      } catch {
        return "failed";
      }
    }),
  );
  return {
    checked: rows.length,
    refreshed: results.filter((r) => r === "refreshed").length,
    reconnect: results.filter((r) => r === "reconnect").length,
    failed: results.filter((r) => r === "failed").length,
  };
}
