// Only imported by the dedicated host worker, never a browser or Vercel route.
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, mkdir, lstat, link, unlink, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable, Writable } from "node:stream";
import { spawn } from "node:child_process";

const MAGIC = Buffer.from("BTBACK01");
const HEADER = MAGIC.length + 12;
const TAG = 16;
const FORMAT = "PG_CUSTOM_AES256GCM_V1";
export { FORMAT };

export function backupKey(value: string | undefined): Buffer {
  if (!value || !/^[0-9a-fA-F]{64}$/.test(value)) throw new Error("BACKUP_KEY_INVALID");
  return Buffer.from(value, "hex");
}

export async function archivePath(directory: string, id: string) {
  if (!isAbsolute(directory) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error("BACKUP_PATH_INVALID");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || (info.mode & 0o077) !== 0) throw new Error("BACKUP_DIR_NOT_PRIVATE");
  return join(directory, id + ".pgdump.enc");
}

async function checksum(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function writeEncryptedArchive(source: Readable, path: string, key: Buffer) {
  const temp = path + "." + randomBytes(8).toString("hex") + ".partial";
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const header = Buffer.concat([MAGIC, nonce]);
  cipher.setAAD(header);
  try {
    async function* encrypted() {
      yield header;
      for await (const chunk of source) yield cipher.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      yield cipher.final();
      yield cipher.getAuthTag();
    }
    await pipeline(Readable.from(encrypted()), createWriteStream(temp, { flags: "wx", mode: 0o600 }));
    const handle = await open(temp, "r+");
    try { await handle.sync(); } finally { await handle.close(); }
    // Atomic publication; never overwrite an existing archive.
    await link(temp, path);
    const parent = await open(dirname(path), "r");
    try { await parent.sync(); } finally { await parent.close(); }
    return { bytes: (await stat(path)).size, sha256: await checksum(path) };
  } finally {
    await unlink(temp).catch(() => {});
  }
}

export async function decryptArchive(path: string, key: Buffer, output: Writable, expectedSha256?: string) {
  if (expectedSha256) {
    const actual = await checksum(path);
    if (!/^[a-f0-9]{64}$/.test(expectedSha256) || !timingSafeEqual(Buffer.from(actual), Buffer.from(expectedSha256))) throw new Error("BACKUP_CHECKSUM_MISMATCH");
  }
  const handle = await open(path, "r");
  const header = Buffer.alloc(HEADER);
  const tag = Buffer.alloc(TAG);
  let size: number;
  try {
    size = (await handle.stat()).size;
    if (size <= HEADER + TAG) throw new Error("BACKUP_ARCHIVE_INVALID");
    await handle.read(header, 0, HEADER, 0);
    await handle.read(tag, 0, TAG, size - TAG);
  } finally { await handle.close(); }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("BACKUP_FORMAT_INVALID");
  const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(MAGIC.length));
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  await pipeline(createReadStream(path, { start: HEADER, end: size - TAG - 1 }), decipher, output);
}

export function discard() { return new Writable({ write(_chunk, _encoding, cb) { cb(); } }); }

export function pgEnvironment(raw: string, caFile?: string) {
  const url = new URL(raw);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.username || !url.pathname.slice(1) || url.port === "6543") throw new Error("BACKUP_DIRECT_URL_REQUIRED");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return {
    PATH: process.env.PATH, HOME: process.env.HOME,
    PGHOST: url.hostname.replace(/^\[|\]$/g, ""), PGPORT: url.port || "5432",
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGSSLMODE: local ? "disable" : "verify-full", PGCONNECT_TIMEOUT: "10",
    ...(caFile ? { PGSSLROOTCERT: caFile } : {}),
  };
}

export function runPg(command: "pg_dump" | "pg_restore", args: string[], env: Record<string, string | undefined>) {
  const child = spawn(command, args, { env: { ...env, NODE_ENV: process.env.NODE_ENV ?? "development" }, stdio: ["pipe", "pipe", "pipe"] });
  // Never print subprocess stderr; it could contain sensitive schema/data.
  child.stderr.resume();
  child.stdin.on("error", () => {}); // pipeline still observes this error; avoid unhandled errors on failed spawn.
  const done = new Promise<void>((resolve, reject) => {
    child.once("error", () => reject(new Error("BACKUP_TOOL_UNAVAILABLE")));
    const timer = setTimeout(() => child.kill("SIGKILL"), 60 * 60 * 1000);
    timer.unref();
    child.once("close", code => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error("BACKUP_TOOL_FAILED")); });
  });
  // Promise may settle before piping completes.
  void done.catch(() => {});
  return { child, done };
}

export async function verifyArchive(path: string, key: Buffer, sha256: string) {
  const { child, done } = runPg("pg_restore", ["--file=-", "--exit-on-error"], { PATH: process.env.PATH });
  child.stdout.resume();
  try {
    // Authenticate every byte independently before interpreting the archive.
    await decryptArchive(path, key, discard(), sha256);
    await Promise.all([decryptArchive(path, key, child.stdin, sha256), done]);
  } catch (error) {
    child.kill();
    await done.catch(() => {});
    throw error;
  }
}

// A drill must target a disposable local database, never the source.
export function validateDrillTarget(source: Pick<ReturnType<typeof pgEnvironment>, "PGDATABASE">, target: ReturnType<typeof pgEnvironment>) {
  if (!["localhost", "127.0.0.1", "::1"].includes(target.PGHOST) ||
      !/^barber_restore_[a-z0-9_]+$/.test(target.PGDATABASE) ||
      target.PGDATABASE === source.PGDATABASE || target.PGSSLMODE !== "disable") {
    throw new Error("DRILL_TARGET_NOT_ISOLATED");
  }
}
