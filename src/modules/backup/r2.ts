import { createHash, createHmac } from "node:crypto";
import { stat, link, unlink } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";

export type R2Config = {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};
type ListedObject = { key: string; lastModified: Date; size: number };

function required(value: string | undefined, name: string): string {
  if (!value || !value.trim()) throw new Error("R2_CONFIG_REQUIRED:" + name);
  return value.trim();
}
export function r2Config(env: Record<string, string | undefined> = process.env): R2Config {
  return {
    accountId: required(env.R2_ACCOUNT_ID, "R2_ACCOUNT_ID"),
    bucket: required(env.R2_BUCKET, "R2_BUCKET"),
    accessKeyId: required(env.R2_ACCESS_KEY_ID, "R2_ACCESS_KEY_ID"),
    secretAccessKey: required(env.R2_SECRET_ACCESS_KEY, "R2_SECRET_ACCESS_KEY"),
  };
}
// Separate server-side token, provisioned with bucket-scoped Object Read only.
export function r2DownloadConfig(env: Record<string, string | undefined> = process.env): R2Config {
  const config = {
    accountId: required(env.R2_ACCOUNT_ID, "R2_ACCOUNT_ID"),
    bucket: required(env.R2_BUCKET, "R2_BUCKET"),
    accessKeyId: required(env.R2_DOWNLOAD_ACCESS_KEY_ID, "R2_DOWNLOAD_ACCESS_KEY_ID"),
    secretAccessKey: required(env.R2_DOWNLOAD_SECRET_ACCESS_KEY, "R2_DOWNLOAD_SECRET_ACCESS_KEY"),
  };
  if (config.accessKeyId === env.R2_ACCESS_KEY_ID?.trim() || config.secretAccessKey === env.R2_SECRET_ACCESS_KEY?.trim())
    throw new Error("R2_DOWNLOAD_CREDENTIAL_REUSED");
  return config;
}
export function r2DownloadsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.BACKUP_DOWNLOADS_ENABLED !== "true") return false;
  try { r2DownloadConfig(env); return true; } catch { return false; }
}
function sha256(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}
function hmac(key: Buffer | string, value: string) {
  return createHmac("sha256", key).update(value).digest();
}
function encodePath(value: string) {
  return value.split("/").map(part => encodeURIComponent(part).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase())).join("/");
}
function canonicalizeQuery(query: string) {
  if (!query) return "";
  return [...new URLSearchParams(query).entries()]
    .map(([key, value]) => [encodePath(key).replaceAll("/", "%2F"), encodePath(value).replaceAll("/", "%2F")] as const)
    .sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([key, value]) => key + "=" + value)
    .join("&");
}
function signedRequest(config: R2Config, method: string, key: string, body?: Buffer, query = "", knownHash?: string) {
  const host = config.accountId + ".r2.cloudflarestorage.com";
  const canonicalUri = "/" + encodeURIComponent(config.bucket) + (key ? "/" + encodePath(key) : "");
  const canonicalQuery = canonicalizeQuery(query);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const payloadHash = knownHash ?? sha256(body ?? Buffer.alloc(0));
  const headers: Record<string, string> = {
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map(n => n + ":" + headers[n].trim() + "\n").join("");
  const signedHeaders = names.join(";");
  const canonicalRequest = [method, canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = date + "/auto/s3/aws4_request";
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
  const kDate = hmac("AWS4" + config.secretAccessKey, date);
  const kRegion = hmac(kDate, "auto");
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  const authorization = "AWS4-HMAC-SHA256 Credential=" + config.accessKeyId + "/" + scope + ", SignedHeaders=" + signedHeaders + ", Signature=" + signature;
  const url = "https://" + host + canonicalUri + (canonicalQuery ? "?" + canonicalQuery : "");
  const wireHeaders = { "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  return { url, headers: { ...wireHeaders, Authorization: authorization } };
}
async function request(config: R2Config, method: string, key: string, body?: Buffer, query = "") {
  const signed = signedRequest(config, method, key, body, query);
  const response = await fetch(signed.url, { method, headers: signed.headers, ...(body ? { body: new Uint8Array(body) } : {}) });
  if (!response.ok) throw new Error("R2_REQUEST_FAILED:" + method + ":" + response.status);
  return response;
}
export async function putR2Object(config: R2Config, key: string, body: Buffer, checksum: string) {
  const signed = signedRequest(config, "PUT", key, body);
  const response = await fetch(signed.url, { method: "PUT", headers: signed.headers, body: new Uint8Array(body) });
  if (!response.ok) throw new Error("R2_UPLOAD_FAILED:" + response.status);
  const head = await request(config, "HEAD", key);
  if (Number(head.headers.get("content-length")) !== body.length) throw new Error("R2_UPLOAD_VERIFY_FAILED");
  const downloaded = await hashR2Object(config, key);
  if (downloaded.sha256 !== checksum || downloaded.bytes !== body.length) throw new Error("R2_UPLOAD_CHECKSUM_MISMATCH");
}
async function hashR2Object(config: R2Config, key: string) {
  const response = await request(config, "GET", key);
  if (!response.body) throw new Error("R2_EMPTY_RESPONSE");
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0])) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: hash.digest("hex"), bytes };
}
// Small manifests only; never buffer database archives.
export async function getR2Object(config: R2Config, key: string, maxBytes = 4096): Promise<Buffer> {
  const response = await request(config, "GET", key);
  if (!response.body) throw new Error("R2_EMPTY_RESPONSE");
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0])) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error("R2_METADATA_TOO_LARGE");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
export async function putR2File(config: R2Config, key: string, path: string, checksum: string) {
  const bytes = (await stat(path)).size;
  const signed = signedRequest(config, "PUT", key, undefined, "", checksum);
  const stream = createReadStream(path);
  try {
    const init: RequestInit & { duplex: "half" } = { method: "PUT",
      headers: { ...signed.headers, "content-length": String(bytes) },
      body: Readable.toWeb(stream) as unknown as BodyInit, duplex: "half" };
    const response = await fetch(signed.url, init);
    if (!response.ok) throw new Error("R2_UPLOAD_FAILED:" + response.status);
  } finally { stream.destroy(); }
  if (!await r2ObjectAvailable(config, key, bytes)) throw new Error("R2_UPLOAD_VERIFY_FAILED");
  const actual = await hashR2Object(config, key);
  if (actual.sha256 !== checksum || actual.bytes !== bytes) throw new Error("R2_UPLOAD_CHECKSUM_MISMATCH");
}
export async function r2ObjectAvailable(config: R2Config, key: string, bytes: number) {
  const signed = signedRequest(config, "HEAD", key);
  const response = await fetch(signed.url, { method: "HEAD", headers: signed.headers });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error("R2_HEAD_FAILED");
  return response.headers.has("content-length") && Number(response.headers.get("content-length")) === bytes;
}
export async function downloadR2Object(config: R2Config, key: string, path: string, expected: { bytes: number; sha256: string }) {
  const response = await request(config, "GET", key);
  if (!response.body) throw new Error("R2_EMPTY_RESPONSE");
  const temp = path + "." + randomUUID() + ".partial";
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), new Transform({
      transform(chunk, _encoding, cb) {
        bytes += chunk.length;
        if (bytes > expected.bytes) return cb(new Error("R2_DOWNLOAD_SIZE_MISMATCH"));
        hash.update(chunk);
        cb(null, chunk);
      }
    }), createWriteStream(temp, { flags: "wx", mode: 0o600 }));
    if (bytes !== expected.bytes || hash.digest("hex") !== expected.sha256) throw new Error("R2_DOWNLOAD_VERIFY_FAILED");
    await link(temp, path);
    return bytes;
  } finally { await unlink(temp).catch(() => {}); }
}
async function listR2Objects(config: R2Config, prefix: string): Promise<ListedObject[]> {
  const result: ListedObject[] = [];
  let token = "";
  const seenTokens = new Set<string>();
  const seenKeys = new Set<string>();
  do {
    const params = new URLSearchParams({ "list-type": "2", prefix });
    if (token) params.set("continuation-token", token);
    const response = await request(config, "GET", "", undefined, params.toString());
    const xml = await response.text();
    if (!/<ListBucketResult(?:\s[^>]*)?>[\s\S]*<\/ListBucketResult>/.test(xml)) throw new Error("R2_LIST_INVALID");
    const flag = xml.match(/<IsTruncated>\s*(true|false)\s*<\/IsTruncated>/i)?.[1];
    if (!flag) throw new Error("R2_LIST_INVALID");
    const truncated = flag.toLowerCase() === "true";
    const nextToken = decodeXml(xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1] ?? "");
    if (truncated && !nextToken) throw new Error("R2_LIST_PAGINATION_INCOMPLETE");
    if (nextToken && seenTokens.has(nextToken)) throw new Error("R2_LIST_PAGINATION_LOOP");
    if (nextToken) seenTokens.add(nextToken);
    const blocks = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) ?? [];
    for (const block of blocks) {
      const key = block.match(/<Key>([\s\S]*?)<\/Key>/)?.[1];
      const modified = block.match(/<LastModified>([\s\S]*?)<\/LastModified>/)?.[1];
      const size = block.match(/<Size>(\d+)<\/Size>/)?.[1];
      if (!key || !modified || !size) throw new Error("R2_LIST_OBJECT_METADATA_INVALID");
      {
        const lastModified = new Date(modified);
        const objectSize = Number(size);
        if (!Number.isFinite(lastModified.getTime()) || !Number.isSafeInteger(objectSize) || objectSize < 0)
          throw new Error("R2_LIST_OBJECT_METADATA_INVALID");
        const decoded = decodeXml(key);
        if (seenKeys.has(decoded)) throw new Error("R2_LIST_DUPLICATE_KEY");
        seenKeys.add(decoded);
        result.push({ key: decoded, lastModified, size: objectSize });
      }
    }
    token = truncated ? nextToken : "";
  } while (token);
  return result;
}
function decodeXml(value: string) {
  return value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}
export type VerifiedBackupSnapshot = { id: string; archiveBytes: number; checksumSha256: string };

export async function pruneR2Backups(config: R2Config, retentionDays: number, now: Date, snapshots: readonly VerifiedBackupSnapshot[], hooks?: {
  verifyProtected: (snapshot: VerifiedBackupSnapshot) => Promise<void>;
  beforeDelete: (id: string) => Promise<void>;
  afterDelete: (id: string) => Promise<void>;
  reconcileMissing: (ids: string[]) => Promise<void>;
}) {
  if (!Number.isInteger(retentionDays) || retentionDays < 30 || retentionDays > 365 || !Number.isFinite(now.getTime()))
    throw new Error("R2_RETENTION_POLICY_INVALID");
  const objects = (await listR2Objects(config, "production/daily/"))
    .filter(o => /^production\/daily\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.pgdump\.enc$/i.test(o.key))
    .sort((a,b) => b.lastModified.getTime() - a.lastModified.getTime());
  const completed = new Map(snapshots.filter(s => /^[0-9a-f]{64}$/i.test(s.checksumSha256) &&
    Number.isSafeInteger(s.archiveBytes) && s.archiveBytes > 0).map(s => [
      `production/daily/${s.id}.pgdump.enc`, s
    ]));
  const candidates = objects.filter(o => completed.get(o.key)?.archiveBytes === o.size);
  // Only prune when two independently re-read, completed archives match the recorded checksum.
  // Unknown, mismatched or incomplete objects remain untouched for investigation.
  const protectedKeys = new Set<string>();
  for (const object of candidates.slice(0, 2)) {
    const snapshot = completed.get(object.key)!;
    const body = await hashR2Object(config, object.key);
    if (body.bytes !== object.size || body.sha256 !== snapshot.checksumSha256.toLowerCase())
      throw new Error("R2_RETENTION_VERIFICATION_FAILED");
    await hooks?.verifyProtected(snapshot);
    protectedKeys.add(object.key);
  }
  if (protectedKeys.size < 2) return { examined: objects.length, deleted: 0, retained: objects.length };
  await hooks?.reconcileMissing(snapshots.filter(s => !objects.some(o => o.key === `production/daily/${s.id}.pgdump.enc`)).map(s => s.id));
  const cutoff = now.getTime() - retentionDays * 86400000;
  let deleted = 0;
  for (const object of candidates) {
    if (object.lastModified.getTime() < cutoff && !protectedKeys.has(object.key)) {
      const id = completed.get(object.key)!.id;
      await hooks?.beforeDelete(id);
      await request(config, "DELETE", object.key);
      await hooks?.afterDelete(id);
      deleted++;
    }
  }
  return { examined: objects.length, deleted, retained: objects.length - deleted };
}

export function createR2DownloadUrl(config: R2Config, key: string, expiresInSeconds = 300, now = new Date(), filename = "backup.pgdump.enc") {
  if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 60 || expiresInSeconds > 600) {
    throw new Error("R2_PRESIGN_EXPIRY_INVALID");
  }
  if (!key || key.startsWith("/") || key.split("/").some(part => part === ".." || part === ".")) {
    throw new Error("R2_OBJECT_KEY_INVALID");
  }
  const host = config.accountId + ".r2.cloudflarestorage.com";
  const canonicalUri = "/" + encodeURIComponent(config.bucket) + "/" + encodePath(key);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const scope = date + "/auto/s3/aws4_request";
  const params = new URLSearchParams({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": config.accessKeyId + "/" + scope,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expiresInSeconds),
    "X-Amz-SignedHeaders": "host",
    "response-content-disposition": `attachment; filename="${filename.replace(/[^a-zA-Z0-9._-]/g, "_")}"`,
    "response-content-type": "application/octet-stream",
  });
  const canonicalQuery = canonicalizeQuery(params.toString());
  const canonicalRequest = ["GET", canonicalUri, canonicalQuery, "host:" + host + "\n", "host", "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
  const kDate = hmac("AWS4" + config.secretAccessKey, date);
  const kRegion = hmac(kDate, "auto");
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  params.set("X-Amz-Signature", signature);
  const finalQuery = canonicalizeQuery(params.toString());
  return "https://" + host + canonicalUri + "?" + finalQuery;
}
