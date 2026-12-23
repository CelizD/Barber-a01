// Authenticated recovery metadata stored independently of the source database.
import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { open, link, unlink } from "node:fs/promises";
import { dirname } from "node:path";
const FORMAT = "PG_CUSTOM_AES256GCM_V1" as const;

export type RecoveryManifest = {
  version: 1;
  id: string;
  format: typeof FORMAT;
  archiveBytes: number;
  checksumSha256: string;
  sourceDatabase: string;
  verifiedAt: string;
  mac: string;
};
type ManifestFields = Omit<RecoveryManifest, "mac">;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function payload(fields: ManifestFields) {
  return JSON.stringify([fields.version, fields.id, fields.format, fields.archiveBytes,
    fields.checksumSha256, fields.sourceDatabase, fields.verifiedAt]);
}
function mac(fields: ManifestFields, key: Buffer) {
  return createHmac("sha256", key).update("BARBERTHEUS_RECOVERY_MANIFEST_V1\0").update(payload(fields)).digest("hex");
}
function validate(fields: ManifestFields, id: string) {
  if (fields.version !== 1 || fields.id !== id || !uuid.test(id) || fields.format !== FORMAT ||
      !Number.isSafeInteger(fields.archiveBytes) || fields.archiveBytes <= 36 ||
      typeof fields.checksumSha256 !== "string" || !/^[a-f0-9]{64}$/.test(fields.checksumSha256) ||
      typeof fields.sourceDatabase !== "string" || !fields.sourceDatabase || fields.sourceDatabase.length > 128 ||
      typeof fields.verifiedAt !== "string" || !Number.isFinite(Date.parse(fields.verifiedAt)))
    throw new Error("RECOVERY_MANIFEST_INVALID");
}
export function makeRecoveryManifest(id: string, archive: { bytes: number; sha256: string }, sourceDatabase: string, key: Buffer): RecoveryManifest {
  const fields: ManifestFields = { version: 1, id, format: FORMAT, archiveBytes: archive.bytes,
    checksumSha256: archive.sha256, sourceDatabase, verifiedAt: new Date().toISOString() };
  validate(fields, id);
  return { ...fields, mac: mac(fields, key) };
}
export function verifyRecoveryManifest(raw: string, id: string, key: Buffer): RecoveryManifest {
  if (Buffer.byteLength(raw) > 4096) throw new Error("RECOVERY_MANIFEST_INVALID");
  const data = JSON.parse(raw) as RecoveryManifest;
  if (!data || typeof data !== "object" || Object.keys(data).length !== 8) throw new Error("RECOVERY_MANIFEST_INVALID");
  validate(data, id);
  if (typeof data.mac !== "string" || !/^[a-f0-9]{64}$/.test(data.mac) ||
      !timingSafeEqual(Buffer.from(data.mac, "hex"), Buffer.from(mac(data, key), "hex")))
    throw new Error("RECOVERY_MANIFEST_AUTH_FAILED");
  return data;
}
export const manifestObjectKey = (id: string) => {
  if (!uuid.test(id)) throw new Error("RECOVERY_MANIFEST_INVALID");
  return `production/daily/${id}.manifest.json`;
};

// Publish local manifest only after its content is durable. Never replace an existing one.
export async function writeRecoveryManifest(path: string, manifest: RecoveryManifest) {
  const bytes = Buffer.from(JSON.stringify(manifest) + "\n");
  const temp = path + "." + randomUUID() + ".partial";
  try {
    const handle = await open(temp, "wx", 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    await link(temp, path);
    const parent = await open(dirname(path), "r");
    try { await parent.sync(); } finally { await parent.close(); }
    return bytes;
  } finally { await unlink(temp).catch(() => {}); }
}
