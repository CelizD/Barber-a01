import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { tenantPaymentAccounts } from "@/db/schema";
import { encryptSensitive, decryptSensitive } from "@/lib/security/crypto";
import { PaymentReconciliationError } from "./payment-errors";

export type ConnectedProvider = "stripe" | "mercadopago";
export type QueryExecutor = Pick<typeof db, "select">;
export type Account = typeof tenantPaymentAccounts.$inferSelect;
export type ProviderContext = {
  token: string;
  account?: Account;
  liveMode: boolean;
  headers: Record<string, string>;
};
const fail = (message: string, status = 503): never => {
  throw new PaymentReconciliationError(message, status);
};
export const tenantAccountsEnabled = () => process.env.TENANT_PAYMENT_ACCOUNTS_ENABLED === "true";
export function accountMode() {
  const mode = process.env.TENANT_PAYMENT_ACCOUNTS_ENV;
  if (mode !== "test" && mode !== "live") return fail("Configura el entorno de cuentas de pago");
  return mode === "live";
}
export function applicationId(provider: ConnectedProvider) {
  const id = (
    provider === "stripe"
      ? process.env.STRIPE_CONNECT_CLIENT_ID
      : process.env.MERCADOPAGO_OAUTH_CLIENT_ID
  )?.trim();
  if (
    !id ||
    id.length > 180 ||
    !(provider === "stripe" ? /^ca_[A-Za-z0-9]+$/ : /^\d{1,24}$/).test(id)
  )
    return fail("Aplicación de pagos no configurada");
  return id;
}
export function platformStripeKey(live: boolean) {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key || !key.startsWith(live ? "sk_live_" : "sk_test_"))
    return fail("Clave Stripe de plataforma no coincide con el entorno");
  return key;
}
export async function selectedAccount(tenantId: string, x: QueryExecutor = db) {
  const [a] = await x
    .select()
    .from(tenantPaymentAccounts)
    .where(
      and(eq(tenantPaymentAccounts.tenantId, tenantId), eq(tenantPaymentAccounts.selected, true)),
    );
  if (!a || !a.ready || a.liveMode !== accountMode())
    return fail("Selecciona una cuenta de cobro verificada");
  return a;
}
export async function accountForWebhook(
  provider: ConnectedProvider,
  identity: string,
  remote = false,
  x: QueryExecutor = db,
) {
  const [a] = await x
    .select()
    .from(tenantPaymentAccounts)
    .where(
      and(
        eq(tenantPaymentAccounts.provider, provider),
        remote
          ? eq(tenantPaymentAccounts.remoteAccountId, identity)
          : eq(tenantPaymentAccounts.id, identity),
      ),
    );
  if (!a) return fail("Cuenta de notificación desconocida", 422);
  return a;
}
/** A non-null account never falls back to the platform key. No credential is returned to clients. */
export async function providerContext(
  provider: ConnectedProvider,
  accountId?: string | null,
  tenantId?: string,
  x: QueryExecutor = db,
): Promise<ProviderContext> {
  if (process.env.PAYMENTS_MODE !== "live") return fail("Operaciones reales deshabilitadas");
  if (!accountId) {
    const token = (
      provider === "stripe" ? process.env.STRIPE_SECRET_KEY : process.env.MERCADOPAGO_ACCESS_TOKEN
    )?.trim();
    if (!token) return fail("Proveedor no configurado");
    return {
      token,
      liveMode:
        provider === "stripe"
          ? !token.startsWith("sk_test_") && !token.startsWith("rk_test_")
          : true,
      headers: {},
    };
  }
  if (!tenantId) return fail("Falta identidad de barbería", 403);
  const [a] = await x
    .select()
    .from(tenantPaymentAccounts)
    .where(
      and(
        eq(tenantPaymentAccounts.id, accountId),
        eq(tenantPaymentAccounts.tenantId, tenantId),
        eq(tenantPaymentAccounts.provider, provider),
      ),
    );
  if (!a || a.liveMode !== accountMode() || a.applicationId !== applicationId(provider))
    return fail("Cuenta vinculada no coincide con la barbería o el entorno");
  if (provider === "stripe")
    return {
      token: platformStripeKey(a.liveMode),
      account: a,
      liveMode: a.liveMode,
      headers: { "Stripe-Account": a.remoteAccountId },
    };
  if (
    a.refreshState !== "IDLE" ||
    !a.accessCiphertext ||
    !a.expiresAt ||
    a.expiresAt <= new Date(Date.now() + 60000)
  )
    return fail("La autorización Mercado Pago venció; vuelve a conectar la misma cuenta");
  const c = openMPCredential(a);
  return { token: c.token, account: a, liveMode: a.liveMode, headers: {} };
}

export function openMPCredential(a: Account): { token: string; refreshToken?: string } {
  try {
    const c = JSON.parse(decryptSensitive(a.accessCiphertext!));
    if (
      c.tenantId !== a.tenantId ||
      c.remoteAccountId !== a.remoteAccountId ||
      c.applicationId !== a.applicationId ||
      c.liveMode !== a.liveMode ||
      typeof c.token !== "string" ||
      !c.token ||
      (c.refreshToken !== undefined && (typeof c.refreshToken !== "string" || !c.refreshToken))
    )
      return fail("Credencial no coincide con la cuenta");
    return { token: c.token, refreshToken: c.refreshToken };
  } catch {
    return fail("Credencial Mercado Pago no disponible");
  }
}
export function sealMPCredential(
  a: Pick<Account, "tenantId" | "remoteAccountId" | "applicationId" | "liveMode">,
  token: string,
  refreshToken?: string,
) {
  return encryptSensitive(
    JSON.stringify({
      tenantId: a.tenantId,
      remoteAccountId: a.remoteAccountId,
      applicationId: a.applicationId,
      liveMode: a.liveMode,
      token,
      ...(refreshToken ? { refreshToken } : {}),
    }),
  );
}
