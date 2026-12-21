import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importPKCS8, SignJWT } from "jose";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import { cardFor, member, type Scope, GrowthError } from "./growth";
import type { SessionPayload } from "@/lib/auth/jwt";
const run = promisify(execFile);
function env(name: string) {
  const v = process.env[name]?.trim();
  if (!v) throw new GrowthError("Proveedor Wallet no configurado");
  return v;
}
function pem(name: string) {
  return env(name).replace(/\\n/g, "\n");
}
function portalUrl() {
  const u = new URL(env("APP_URL"));
  if (u.protocol !== "https:" && process.env.NODE_ENV === "production")
    throw new GrowthError("APP_URL debe utilizar HTTPS");
  return new URL("/dashboard/client", u).href;
}
export function walletReadiness() {
  const enabled = process.env.LOYALTY_WALLET_ENABLED === "true";
  return {
    apple:
      enabled &&
      [
        "APPLE_WALLET_PASS_TYPE_ID",
        "APPLE_WALLET_TEAM_ID",
        "APPLE_WALLET_CERT_PEM",
        "APPLE_WALLET_KEY_PEM",
        "APPLE_WALLET_WWDR_PEM",
        "APP_URL",
      ].every((k) => !!process.env[k]?.trim()),
    google:
      enabled &&
      [
        "GOOGLE_WALLET_ISSUER_ID",
        "GOOGLE_WALLET_CLASS_ID",
        "GOOGLE_WALLET_SERVICE_EMAIL",
        "GOOGLE_WALLET_PRIVATE_KEY",
        "APP_URL",
      ].every((k) => !!process.env[k]?.trim()),
  };
}
export type PassData = { id: string; shopName: string; balance: number; url: string };
export async function walletData(s: SessionPayload, p: Scope): Promise<PassData> {
  const m = await member(db, s, p);
  const id = await cardFor(s, p);
  const r = await db.execute(
    sql`SELECT public.loyalty_available_balance(${p.tenantId}::uuid,${p.clientId}::uuid) AS balance`,
  );
  return {
    id,
    shopName: String(m.shop_name),
    balance: Number(r.rows[0].balance),
    url: portalUrl(),
  };
}
export type AppleUpdateData = {
  authenticationToken: string;
  webServiceURL: string;
  active: boolean;
  cardId?: string;
};
export function applePassJson(
  p: PassData,
  passTypeId: string,
  teamId: string,
  update?: AppleUpdateData,
) {
  return {
    ...(update
      ? {
          authenticationToken: update.authenticationToken,
          webServiceURL: update.webServiceURL,
          voided: !update.active,
        }
      : {}),
    formatVersion: 1,
    passTypeIdentifier: passTypeId,
    teamIdentifier: teamId,
    serialNumber: p.id,
    organizationName: "BARBERTHEUS",
    description: "Tarjeta de fidelidad de " + p.shopName,
    logoText: p.shopName,
    foregroundColor: "rgb(245, 241, 232)",
    backgroundColor: "rgb(20, 20, 22)",
    labelColor: "rgb(220, 186, 121)",
    storeCard: {
      primaryFields: [{ key: "member", label: "FIDELIDAD", value: p.shopName }],
      secondaryFields: [
        {
          key: "points",
          label: update ? "PUNTOS DISPONIBLES" : "PUNTOS AL EMITIR",
          value: Math.max(0, p.balance),
        },
      ],
      backFields: [
        { key: "portal", label: "Saldo y canje actualizados", value: p.url },
        {
          key: "info",
          label: "Información",
          value:
            "Tarjeta de identificación. No es un medio de pago ni un código de canje. Consulta el saldo actual en el portal.",
        },
      ],
    },
    barcodes:
      update && !update.active
        ? []
        : [
            {
              format: "PKBarcodeFormatQR",
              message: "BARBERTHEUS-CARD:" + (update?.cardId ?? p.id),
              messageEncoding: "iso-8859-1",
            },
          ],
  };
}
// ZIP store format (no external dependency). The manifest hashes and CMS signature are independent.
function crc32(b: Buffer) {
  let c = 0xffffffff;
  for (const x of b) {
    c ^= x;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}
export function zipStored(files: Record<string, Buffer>) {
  const chunks: Buffer[] = [],
    directory: Buffer[] = [];
  let offset = 0;
  for (const [name, bytes] of Object.entries(files)) {
    const n = Buffer.from(name),
      crc = crc32(bytes),
      h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50);
    h.writeUInt16LE(20, 4);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(bytes.length, 18);
    h.writeUInt32LE(bytes.length, 22);
    h.writeUInt16LE(n.length, 26);
    const d = Buffer.alloc(46);
    d.writeUInt32LE(0x02014b50);
    d.writeUInt16LE(20, 4);
    d.writeUInt16LE(20, 6);
    d.writeUInt32LE(crc, 16);
    d.writeUInt32LE(bytes.length, 20);
    d.writeUInt32LE(bytes.length, 24);
    d.writeUInt16LE(n.length, 28);
    d.writeUInt32LE(offset, 42);
    chunks.push(h, n, bytes);
    directory.push(d, n);
    offset += h.length + n.length + bytes.length;
  }
  const central = Buffer.concat(directory),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, central, end]);
}
export async function applePass(p: PassData, update?: AppleUpdateData) {
  if (!walletReadiness().apple) throw new GrowthError("Apple Wallet todavía no está configurado");
  const files: Record<string, Buffer> = {
    "pass.json": Buffer.from(
      JSON.stringify(
        applePassJson(p, env("APPLE_WALLET_PASS_TYPE_ID"), env("APPLE_WALLET_TEAM_ID"), update),
      ),
    ),
    "icon.png": await readFile(join(process.cwd(), "public/icons/wallet/icon.png")),
    "icon@2x.png": await readFile(join(process.cwd(), "public/icons/wallet/icon@2x.png")),
    "icon@3x.png": await readFile(join(process.cwd(), "public/icons/wallet/icon@3x.png")),
  };
  files["manifest.json"] = Buffer.from(
    JSON.stringify(
      Object.fromEntries(
        Object.entries(files).map(([k, v]) => [k, createHash("sha1").update(v).digest("hex")]),
      ),
    ),
  );
  const dir = await mkdtemp(join(tmpdir(), "bt-pass-"));
  try {
    for (const [file, data] of Object.entries({
      "manifest.json": files["manifest.json"],
      "cert.pem": pem("APPLE_WALLET_CERT_PEM"),
      "key.pem": pem("APPLE_WALLET_KEY_PEM"),
      "wwdr.pem": pem("APPLE_WALLET_WWDR_PEM"),
    }))
      await writeFile(join(dir, file), data, { mode: 0o600 });
    await run(
      "openssl",
      [
        "cms",
        "-sign",
        "-binary",
        "-in",
        join(dir, "manifest.json"),
        "-signer",
        join(dir, "cert.pem"),
        "-inkey",
        join(dir, "key.pem"),
        "-certfile",
        join(dir, "wwdr.pem"),
        "-outform",
        "DER",
        "-out",
        join(dir, "signature"),
      ],
      { timeout: 10000 },
    );
    files.signature = await readFile(join(dir, "signature"));
    return zipStored(files);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export function googleObject(p: PassData, issuer: string, classId: string) {
  if (!/^\d+$/.test(issuer) || !classId.startsWith(issuer + ".") || !/^[\w.-]+$/.test(classId))
    throw new GrowthError("Clase Google Wallet inválida");
  return {
    id: issuer + ".bt_" + p.id,
    classId,
    state: "ACTIVE",
    accountId: p.id,
    accountName: p.shopName,
    barcode: { type: "QR_CODE", value: "BARBERTHEUS-CARD:" + p.id },
    loyaltyPoints: {
      label: "Puntos al emitir",
      balance: { int: Math.max(0, Math.min(p.balance, 2147483647)) },
    },
    linksModuleData: {
      uris: [{ uri: p.url, description: "Saldo y canje actualizados", id: "portal" }],
    },
  };
}
export async function googlePass(p: PassData) {
  if (!walletReadiness().google) throw new GrowthError("Google Wallet todavía no está configurado");
  const obj = googleObject(p, env("GOOGLE_WALLET_ISSUER_ID"), env("GOOGLE_WALLET_CLASS_ID"));
  const now = Math.floor(Date.now() / 1000);
  const jwt = await new SignJWT({
    typ: "savetowallet",
    origins: [new URL(p.url).hostname],
    payload: { loyaltyObjects: [obj] },
  })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(env("GOOGLE_WALLET_SERVICE_EMAIL"))
    .setAudience("google")
    .setIssuedAt(now)
    .setExpirationTime(now + 600)
    .sign(await importPKCS8(pem("GOOGLE_WALLET_PRIVATE_KEY"), "RS256"));
  return "https://pay.google.com/gp/v/save/" + jwt;
}
