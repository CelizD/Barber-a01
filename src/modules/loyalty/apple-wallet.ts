import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { connect } from "node:http2";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { encryptSensitive, decryptSensitive } from "@/lib/security/crypto";
import { withCronAdvisoryLock } from "@/lib/security/cron";
import type { SessionPayload } from "@/lib/auth/jwt";
import { cardFor, member, GrowthError, type Scope } from "./growth";
import { applePass, walletReadiness } from "./wallet";

export type AppleConfig = { passType: string; secret: string; url: string };
export function appleUpdatesEnabled() {
  return (
    walletReadiness().apple &&
    process.env.APPLE_WALLET_SYNC_MODE === "live" &&
    (process.env.APPLE_WALLET_AUTH_SECRET?.trim().length ?? 0) >= 32 &&
    !!process.env.APP_URL?.startsWith("https://")
  );
}
export function appleConfig(): AppleConfig {
  if (!appleUpdatesEnabled()) throw new GrowthError("Apple Wallet todavía no está configurado");
  return {
    passType: process.env.APPLE_WALLET_PASS_TYPE_ID!.trim(),
    secret: process.env.APPLE_WALLET_AUTH_SECRET!.trim(),
    url: new URL("/", process.env.APP_URL!).origin,
  };
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const validDevice = (v: string) => /^[a-zA-Z0-9_.-]{16,256}$/.test(v);
export const validPushToken = (v: string) => /^[0-9a-fA-F]{32,512}$/.test(v) && v.length % 2 === 0;
const hash = (v: string) => createHash("sha256").update(v).digest("hex");
export function appleToken(c: AppleConfig, id: string) {
  return createHmac("sha256", c.secret)
    .update("apple-wallet:" + c.passType + ":" + id)
    .digest("hex");
}
export function appleAuthorized(c: AppleConfig, type: string, id: string, auth: string | null) {
  if (type !== c.passType || !uuid.test(id) || !auth || !/^ApplePass [a-f0-9]{64}$/.test(auth))
    return false;
  return timingSafeEqual(Buffer.from(auth.slice(10)), Buffer.from(appleToken(c, id)));
}
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
// A transaction-wide lock serializes update tags in commit order, avoiding missed cursor updates.
async function nextTag(tx: Tx) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(700103)`);
  return String(
    (await tx.execute(sql`SELECT nextval('public.loyalty_apple_update_tag') AS version`)).rows[0]
      .version,
  );
}
export async function registerAppleCard(s: SessionPayload, p: Scope, c: AppleConfig) {
  const card = await cardFor(s, p);
  return db.transaction(async (tx) => {
    await member(tx, s, p);
    const r =
      await tx.execute(sql`INSERT INTO public.loyalty_apple_passes(tenant_id,client_id,user_id,card_id,pass_type)
      SELECT tenant_id,client_id,${s.sub}::uuid,id,${c.passType} FROM public.loyalty_wallet_cards
      WHERE id=${card}::uuid AND tenant_id=${p.tenantId}::uuid AND client_id=${p.clientId}::uuid
      ON CONFLICT(card_id,user_id,pass_type) DO UPDATE SET refresh_at=now() RETURNING id`);
    if (!r.rows[0]) throw new GrowthError("Perfil no disponible");
    return String(r.rows[0].id);
  });
}
// Lock before evaluating current membership; never give an old device a newly assigned user's balance.
export async function refreshApplePass(c: AppleConfig, id: string) {
  return db.transaction(async (tx) => {
    const old = (
      await tx.execute(
        sql`SELECT * FROM public.loyalty_apple_passes WHERE id=${id}::uuid AND pass_type=${c.passType} FOR UPDATE`,
      )
    ).rows[0];
    if (!old) return null;
    const row = (
      await tx.execute(sql`SELECT m.shop_name, CASE WHEN m.user_id IS NULL THEN 0 ELSE public.loyalty_available_balance(p.tenant_id,p.client_id) END AS balance,
      m.user_id IS NOT NULL AS active, p.card_id FROM public.loyalty_apple_passes p LEFT JOIN public.loyalty_verified_members m
      ON (p.tenant_id,p.client_id,p.user_id)=(m.tenant_id,m.client_id,m.user_id) AND p.card_id IS NOT NULL WHERE p.id=${id}::uuid`)
    ).rows[0];
    const state = {
      active: row.active === true,
      cardId: row.active && row.card_id ? String(row.card_id) : undefined,
      shopName: row.active ? String(row.shop_name) : "Membresía inactiva",
      balance: Math.max(0, Math.min(Number(row.balance), 2147483647)),
    };
    if (
      String(old.version) === "0" ||
      old.active !== state.active ||
      old.shop_name !== state.shopName ||
      Number(old.balance) !== state.balance
    ) {
      const tag = await nextTag(tx);
      await tx.execute(
        sql`UPDATE public.loyalty_apple_passes SET active=${state.active},shop_name=${state.shopName},balance=${state.balance},version=${tag}::bigint,refresh_at=now()+interval '1 day' WHERE id=${id}::uuid`,
      );
      await tx.execute(
        sql`UPDATE public.loyalty_apple_registrations SET attempts=0,next_attempt_at=now(),last_error=NULL WHERE pass_id=${id}::uuid`,
      );
    } else
      await tx.execute(
        sql`UPDATE public.loyalty_apple_passes SET refresh_at=now()+interval '1 day' WHERE id=${id}::uuid`,
      );
    return state;
  });
}
export async function updatedApplePass(c: AppleConfig, id: string) {
  const state = await refreshApplePass(c, id);
  if (!state) return null;
  return applePass(
    { id, shopName: state.shopName, balance: state.balance, url: c.url + "/dashboard/client" },
    {
      authenticationToken: appleToken(c, id),
      webServiceURL: c.url + "/api/wallet/apple",
      active: state.active,
      cardId: state.cardId,
    },
  );
}
export async function issueAppleWallet(s: SessionPayload, p: Scope) {
  const c = appleConfig(),
    id = await registerAppleCard(s, p, c);
  const pass = await updatedApplePass(c, id);
  await member(db, s, p);
  if (!pass) throw new GrowthError("Tarjeta no disponible");
  return pass;
}
export async function registerAppleDevice(
  c: AppleConfig,
  id: string,
  device: string,
  token: string,
) {
  if (!validDevice(device) || !validPushToken(token) || !uuid.test(id)) return 400;
  return db.transaction(async (tx) => {
    const p = (
      await tx.execute(
        sql`SELECT id,version FROM public.loyalty_apple_passes WHERE id=${id}::uuid AND pass_type=${c.passType} FOR UPDATE`,
      )
    ).rows[0];
    if (!p) return 401;
    const key = hash(device);
    const old = (
      await tx.execute(
        sql`SELECT push_ciphertext FROM public.loyalty_apple_registrations WHERE pass_id=${id}::uuid AND device_hash=${key}`,
      )
    ).rows[0];
    if (old && decryptSensitive(String(old.push_ciphertext)) === token.toLowerCase()) return 200;
    if (!old) {
      const count = (
        await tx.execute(
          sql`SELECT count(*) AS n FROM public.loyalty_apple_registrations WHERE pass_id=${id}::uuid`,
        )
      ).rows[0];
      if (Number(count.n) >= 10) return 429;
    }
    const tag = await nextTag(tx);
    await tx.execute(sql`INSERT INTO public.loyalty_apple_registrations(pass_id,device_hash,push_ciphertext,registered_version)
      VALUES(${id}::uuid,${key},${encryptSensitive(token.toLowerCase())},${tag}::bigint)
      ON CONFLICT(pass_id,device_hash) DO UPDATE SET push_ciphertext=excluded.push_ciphertext,registered_version=excluded.registered_version,notified_version=0,attempts=0,next_attempt_at=now(),last_error=NULL`);
    return old ? 200 : 201;
  });
}
export async function unregisterAppleDevice(c: AppleConfig, id: string, device: string) {
  await db.execute(
    sql`DELETE FROM public.loyalty_apple_registrations r USING public.loyalty_apple_passes p WHERE r.pass_id=p.id AND p.id=${id}::uuid AND p.pass_type=${c.passType} AND r.device_hash=${hash(device)}`,
  );
}
export async function listApplePasses(c: AppleConfig, device: string, since: string) {
  if (!validDevice(device) || !/^\d{1,19}$/.test(since) || BigInt(since) > 9223372036854775807n)
    return null;
  const rows = (
    await db.execute(sql`SELECT p.id,greatest(p.version,r.registered_version) AS tag FROM public.loyalty_apple_registrations r
    JOIN public.loyalty_apple_passes p ON p.id=r.pass_id WHERE r.device_hash=${hash(device)} AND p.pass_type=${c.passType}
    AND greatest(p.version,r.registered_version)>${since}::bigint ORDER BY tag,p.id LIMIT 100`)
  ).rows;
  if (!rows.length) return null;
  return { serialNumbers: rows.map((r) => String(r.id)), lastUpdated: String(rows.at(-1)!.tag) };
}

export class ApplePushError extends Error {
  constructor(
    public readonly code: string,
    public readonly retry: boolean,
    public readonly invalid = false,
  ) {
    super(code);
  }
}
export type ApplePushProvider = (token: string, passType: string) => Promise<void>;
// PassKit uses the signing certificate for a production APNs connection; no advertising payloads.
export async function sendApplePush(token: string, passType: string) {
  if (!validPushToken(token)) throw new ApplePushError("INVALID_TOKEN", false, true);
  await new Promise<void>((resolve, reject) => {
    const client = connect("https://api.push.apple.com", {
      cert: process.env.APPLE_WALLET_CERT_PEM!.replace(/\\n/g, "\n"),
      key: process.env.APPLE_WALLET_KEY_PEM!.replace(/\\n/g, "\n"),
    });
    let settled = false;
    const finish = (err?: ApplePushError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.destroy();
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => finish(new ApplePushError("TIMEOUT", true)), 5000);
    client.on("error", () => finish(new ApplePushError("NETWORK", true)));
    const req = client.request({
      ":method": "POST",
      ":path": "/3/device/" + token,
      "apns-topic": passType,
      "apns-push-type": "background",
      "apns-priority": "5",
      "content-type": "application/json",
    });
    let status = 0,
      body = "";
    req.on("response", (h) => {
      status = Number(h[":status"]);
    });
    req.on("data", (b) => {
      if (body.length < 2048) body += String(b);
    });
    req.on("error", () => finish(new ApplePushError("NETWORK", true)));
    req.on("end", () => {
      if (status === 200) return finish();
      let reason = "";
      try {
        reason = JSON.parse(body).reason;
      } catch {}
      finish(
        new ApplePushError(
          "HTTP_" + status,
          status === 429 || status >= 500 || status === 0,
          status === 410 || reason === "BadDeviceToken",
        ),
      );
    });
    req.end("{}");
  });
}
export async function processAppleUpdates(c: AppleConfig, provider: ApplePushProvider) {
  const due = (
    await db.execute(
      sql`SELECT id FROM public.loyalty_apple_passes WHERE pass_type=${c.passType} AND refresh_at<=now() ORDER BY refresh_at,id LIMIT 30`,
    )
  ).rows;
  for (const row of due) await refreshApplePass(c, String(row.id));
  const jobs = (
    await db.execute(sql`SELECT r.*,p.version,p.pass_type FROM public.loyalty_apple_registrations r JOIN public.loyalty_apple_passes p ON r.pass_id=p.id
    WHERE p.pass_type=${c.passType} AND r.notified_version<p.version AND r.attempts<8 AND r.next_attempt_at<=now()
    ORDER BY r.next_attempt_at,r.pass_id,r.device_hash LIMIT 3`)
  ).rows;
  let sent = 0,
    failed = 0,
    removed = 0;
  for (const j of jobs) {
    const match = sql`pass_id=${String(j.pass_id)}::uuid AND device_hash=${String(j.device_hash)} AND push_ciphertext=${String(j.push_ciphertext)}`;
    try {
      await provider(decryptSensitive(String(j.push_ciphertext)), c.passType);
      await db.execute(
        sql`UPDATE public.loyalty_apple_registrations SET notified_version=greatest(notified_version,${String(j.version)}::bigint),attempts=0,last_error=NULL,next_attempt_at=now() WHERE ${match}`,
      );
      sent++;
    } catch (e) {
      const error = e instanceof ApplePushError ? e : new ApplePushError("PUSH_FAILED", true);
      if (error.invalid) {
        await db.execute(sql`DELETE FROM public.loyalty_apple_registrations WHERE ${match}`);
        removed++;
      } else {
        await db.execute(sql`UPDATE public.loyalty_apple_registrations r SET attempts=CASE WHEN ${error.retry} THEN r.attempts+1 ELSE 8 END,
          next_attempt_at=now()+${Math.min(1440, 2 ** Number(j.attempts))}*interval '1 minute',last_error=${error.code}
          WHERE ${match} AND EXISTS(SELECT 1 FROM public.loyalty_apple_passes p WHERE p.id=r.pass_id AND p.version=${String(j.version)}::bigint)`);
        failed++;
      }
    }
  }
  return { refreshed: due.length, sent, failed, removed };
}
export async function runAppleWalletSync() {
  if (!appleUpdatesEnabled()) return { disabled: true };
  try {
    const locked = await withCronAdvisoryLock(700104, () =>
      processAppleUpdates(appleConfig(), sendApplePush),
    );
    return locked.acquired ? locked.result : { skipped: "already_running" };
  } catch {
    return { error: "APPLE_WALLET_SYNC_UNAVAILABLE" };
  }
}
