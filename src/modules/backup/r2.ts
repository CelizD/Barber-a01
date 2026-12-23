import { createHash, createHmac } from "node:crypto";
import { writeFile, stat } from "node:fs/promises";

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
  return {
    accountId: required(env.R2_ACCOUNT_ID, "R2_ACCOUNT_ID"),
    bucket: required(env.R2_BUCKET, "R2_BUCKET"),
    accessKeyId: required(env.R2_DOWNLOAD_ACCESS_KEY_ID, "R2_DOWNLOAD_ACCESS_KEY_ID"),
    secretAccessKey: required(env.R2_DOWNLOAD_SECRET_ACCESS_KEY, "R2_DOWNLOAD_SECRET_ACCESS_KEY"),
  };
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
function signedRequest(config: R2Config, method: string, key: string, body?: Buffer, query = "") {
  const host = config.accountId + ".r2.cloudflarestorage.com";
  const canonicalUri = "/" + encodeURIComponent(config.bucket) + (key ? "/" + encodePath(key) : "");
  const canonicalQuery = canonicalizeQuery(query);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const payloadHash = sha256(body ?? Buffer.alloc(0));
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
  const downloaded = await getR2Object(config, key);
  if (sha256(downloaded) !== checksum) throw new Error("R2_UPLOAD_CHECKSUM_MISMATCH");
}
export async function getR2Object(config: R2Config, key: string): Promise<Buffer> {
  return Buffer.from(await (await request(config, "GET", key)).arrayBuffer());
}
export async function downloadR2Object(config: R2Config, key: string, path: string) {
  const body = await getR2Object(config, key);
  await writeFile(path, body, { flag: "wx", mode: 0o600 });
  return (await stat(path)).size;
}
async function listR2Objects(config: R2Config, prefix: string): Promise<ListedObject[]> {
  const result: ListedObject[] = [];
  let token = "";
  do {
    const params = new URLSearchParams({ "list-type": "2", prefix });
    if (token) params.set("continuation-token", token);
    const response = await request(config, "GET", "", undefined, params.toString());
    const xml = await response.text();
    const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
    const blocks = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) ?? [];
    for (const block of blocks) {
      const key = block.match(/<Key>([\s\S]*?)<\/Key>/)?.[1];
      const modified = block.match(/<LastModified>([\s\S]*?)<\/LastModified>/)?.[1];
      const size = block.match(/<Size>(\d+)<\/Size>/)?.[1];
      if (key && modified && size) {
        const lastModified = new Date(modified);
        const objectSize = Number(size);
        if (!Number.isFinite(lastModified.getTime()) || !Number.isSafeInteger(objectSize) || objectSize < 0)
          throw new Error("R2_LIST_OBJECT_METADATA_INVALID");
        result.push({ key: decodeXml(key), lastModified, size: objectSize });
      }
    }
    const nextToken = decodeXml(xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1] ?? "");
    if (truncated && !nextToken) throw new Error("R2_LIST_PAGINATION_INCOMPLETE");
    token = nextToken;
  } while (token);
  return result;
}
function decodeXml(value: string) {
  return value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}
export async function pruneR2Backups(config: R2Config, retentionDays = 30, now = new Date()) {
  if (!Number.isInteger(retentionDays) || retentionDays < 30 || retentionDays > 365) throw new Error("R2_RETENTION_POLICY_INVALID");
  const objects = (await listR2Objects(config, "production/daily/"))
    .filter(o => /^production\/daily\/[0-9a-f-]{36}\.pgdump\.enc$/i.test(o.key))
    .sort((a,b) => b.lastModified.getTime() - a.lastModified.getTime());
  const protectedKeys = new Set(objects.slice(0, 2).map(o => o.key));
  const cutoff = now.getTime() - retentionDays * 86400000;
  let deleted = 0;
  for (const object of objects) {
    if (object.lastModified.getTime() < cutoff && !protectedKeys.has(object.key)) {
      await request(config, "DELETE", object.key);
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
