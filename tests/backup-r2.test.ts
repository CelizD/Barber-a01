import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { createR2DownloadUrl, putR2Object, pruneR2Backups, r2Config, r2DownloadConfig, r2DownloadsEnabled } from "@/modules/backup/r2";
afterEach(() => vi.unstubAllGlobals());

describe("F02.08 Cloudflare R2 configuration and retention guard", () => {
  it("requires bucket-scoped credentials and never prints or derives secrets", () => {
    expect(() => r2Config({})).toThrow("R2_CONFIG_REQUIRED:R2_ACCOUNT_ID");
    expect(r2Config({
      R2_ACCOUNT_ID: "account-fixture",
      R2_BUCKET: "barbertheus-backups",
      R2_ACCESS_KEY_ID: "access-fixture",
      R2_SECRET_ACCESS_KEY: "secret-fixture",
    })).toEqual({
      accountId: "account-fixture",
      bucket: "barbertheus-backups",
      accessKeyId: "access-fixture",
      secretAccessKey: "secret-fixture",
    });
  });

  it("keeps Staff downloads disabled unless explicitly enabled with separate read credentials", () => {
    const env = { R2_ACCOUNT_ID: "account-fixture", R2_BUCKET: "barbertheus-backups",
      R2_ACCESS_KEY_ID: "worker-access", R2_SECRET_ACCESS_KEY: "worker-secret" };
    expect(r2DownloadsEnabled(env)).toBe(false);
    expect(r2DownloadsEnabled({ ...env, BACKUP_DOWNLOADS_ENABLED: "true" })).toBe(false);
    const readEnv = { ...env, BACKUP_DOWNLOADS_ENABLED: "true",
      R2_DOWNLOAD_ACCESS_KEY_ID: "read-access", R2_DOWNLOAD_SECRET_ACCESS_KEY: "read-secret" };
    expect(r2DownloadsEnabled(readEnv)).toBe(true);
    expect(r2DownloadConfig(readEnv).accessKeyId).toBe("read-access");
  });

  it("refuses retention shorter than 30 days before contacting storage", async () => {
    const config = {
      accountId: "account-fixture",
      bucket: "barbertheus-backups",
      accessKeyId: "access-fixture",
      secretAccessKey: "secret-fixture",
    };
    await expect(pruneR2Backups(config, 29, new Date(), [])).rejects.toThrow("R2_RETENTION_POLICY_INVALID");
    await expect(pruneR2Backups(config, 0, new Date(), [])).rejects.toThrow("R2_RETENTION_POLICY_INVALID");
    await expect(pruneR2Backups(config, 366, new Date(), [])).rejects.toThrow("R2_RETENTION_POLICY_INVALID");
  });
});

it("signs R2 PUT, verifies object size and reads bytes back for SHA-256", async () => {
  const body = Buffer.from("encrypted backup fixture");
  const checksum = createHash("sha256").update(body).digest("hex");
  const calls: { url: string; method: string; authorization: string | null }[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, authorization: new Headers(init?.headers).get("authorization") });
    if (method === "PUT") return new Response(null, { status: 200 });
    if (method === "HEAD") return new Response(null, { status: 200, headers: { "content-length": String(body.length) } });
    if (method === "GET") return new Response(body, { status: 200 });
    return new Response(null, { status: 500 });
  });
  await putR2Object({
    accountId: "account-fixture",
    bucket: "barbertheus-backups",
    accessKeyId: "access-fixture",
    secretAccessKey: "secret-fixture",
  }, "production/daily/00000000-0000-4000-8000-000000000000.pgdump.enc", body, checksum);
  expect(calls.map(call => call.method)).toEqual(["PUT", "HEAD", "GET"]);
  expect(calls.every(call => call.url.startsWith("https://account-fixture.r2.cloudflarestorage.com/barbertheus-backups/"))).toBe(true);
  expect(calls.every(call => call.authorization?.startsWith("AWS4-HMAC-SHA256 Credential=access-fixture/"))).toBe(true);
});


describe("F02.08 R2 retention behavior", () => {
  const config = {
    accountId: "account-fixture",
    bucket: "barbertheus-backups",
    accessKeyId: "access-fixture",
    secretAccessKey: "secret-fixture",
  };

  it("deletes only expired daily backup objects and protects the two newest", async () => {
    const now = new Date("2026-12-23T12:00:00.000Z");
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const entries = [
      { key: id(1), date: "2026-10-01T00:00:00.000Z" },
      { key: id(2), date: "2026-10-02T00:00:00.000Z" },
      { key: id(3), date: "2026-12-20T00:00:00.000Z" },
      { key: id(4), date: "2026-12-22T00:00:00.000Z" },
    ];
    const bytes = Buffer.alloc(123, 7);
    const snapshots = entries.map(e => ({ id: e.key, archiveBytes: bytes.length, checksumSha256: createHash("sha256").update(bytes).digest("hex") }));
    const deleted: string[] = [];
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url.pathname}${url.search}`);
      if (method === "GET" && !url.searchParams.has("list-type")) return new Response(new Uint8Array(bytes));
      if (method === "GET") {
        const xml = `<ListBucketResult><IsTruncated>false</IsTruncated>${entries.map(e =>
          `<Contents><Key>production/daily/${e.key}.pgdump.enc</Key><LastModified>${e.date}</LastModified><Size>123</Size></Contents>`
        ).join("")}</ListBucketResult>`;
        return new Response(xml, { status: 200 });
      }
      if (method === "DELETE") {
        deleted.push(decodeURIComponent(url.pathname.split("/").slice(2).join("/")));
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 405 });
    });

    const result = await pruneR2Backups(config, 30, now, snapshots);
    expect(result).toEqual({ examined: 4, deleted: 2, retained: 2 });
    expect(deleted.sort()).toEqual([
      `production/daily/${id(1)}.pgdump.enc`,
      `production/daily/${id(2)}.pgdump.enc`,
    ]);
    expect(calls.filter(c => c.startsWith("DELETE "))).toHaveLength(2);
  });

  it("follows all R2 list pages and decodes continuation tokens before requesting the next page", async () => {
    const firstId = "00000000-0000-4000-8000-000000000001";
    const secondId = "00000000-0000-4000-8000-000000000002";
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = new URL(String(input));
      urls.push(url.search);
      if (!url.searchParams.has("continuation-token")) {
        return new Response(`<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>page&amp;two</NextContinuationToken><Contents><Key>production/daily/${firstId}.pgdump.enc</Key><LastModified>2026-12-20T00:00:00.000Z</LastModified><Size>100</Size></Contents></ListBucketResult>`, { status: 200 });
      }
      expect(url.searchParams.get("continuation-token")).toBe("page&two");
      return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>production/daily/${secondId}.pgdump.enc</Key><LastModified>2026-12-21T00:00:00.000Z</LastModified><Size>200</Size></Contents></ListBucketResult>`, { status: 200 });
    });
    const result = await pruneR2Backups(config, 30, new Date("2026-12-23T00:00:00.000Z"), []);
    expect(result).toEqual({ examined: 2, deleted: 0, retained: 2 });
    expect(urls).toHaveLength(2);
  });

  it("fails closed when R2 says a listing is truncated but omits the continuation token", async () => {
    vi.stubGlobal("fetch", async () => new Response(`<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>`, { status: 200 }));
    await expect(pruneR2Backups(config, 30, new Date(), [])).rejects.toThrow("R2_LIST_PAGINATION_INCOMPLETE");
  });
});


it("creates a short-lived signed Staff download URL without exposing the secret", () => {
  const config = {
    accountId: "account-fixture",
    bucket: "barbertheus-backups",
    accessKeyId: "access-fixture",
    secretAccessKey: "never-expose-this-secret",
  };
  const url = createR2DownloadUrl(config, "production/daily/00000000-0000-4000-8000-000000000000.pgdump.enc", 300, new Date("2026-12-23T12:00:00.000Z"));
  const parsed = new URL(url);
  expect(parsed.hostname).toBe("account-fixture.r2.cloudflarestorage.com");
  expect(parsed.pathname).toContain("barbertheus-backups/production/daily/");
  expect(parsed.searchParams.get("X-Amz-Expires")).toBe("300");
  expect(parsed.searchParams.get("X-Amz-Signature")).toMatch(/^[a-f0-9]{64}$/);
  expect(url).not.toContain(config.secretAccessKey);
  expect(() => createR2DownloadUrl(config, "../../other-bucket/secret" )).toThrow("R2_OBJECT_KEY_INVALID");
  expect(() => createR2DownloadUrl(config, "production/daily/file", 3600)).toThrow("R2_PRESIGN_EXPIRY_INVALID");
});

it("retains two newest archives and deletes only expired daily backup objects", async () => {
  const now = new Date("2026-12-23T12:00:00.000Z");
  const keys = ["newest", "recent", "expired-a", "expired-b"];
  const ages = [1, 10, 31, 45];
  const xml = `<ListBucketResult><IsTruncated>false</IsTruncated>${keys.map((_, index) => `<Contents><Key>production/daily/00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}.pgdump.enc</Key><LastModified>${new Date(now.getTime() - ages[index] * 86400000).toISOString()}</LastModified><Size>123</Size></Contents>`).join("")}</ListBucketResult>`;
  const bytes = Buffer.alloc(123, 7);
  const snapshots = keys.map((_, index) => ({ id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, archiveBytes: bytes.length, checksumSha256: createHash("sha256").update(bytes).digest("hex") }));
  const calls: { method: string; search: string }[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push({ method, search: url.search });
    if (method === "GET") return url.searchParams.has("list-type") ? new Response(xml, { status: 200 }) : new Response(new Uint8Array(bytes));
    if (method === "DELETE") return new Response(null, { status: 204 });
    return new Response(null, { status: 500 });
  });
  const result = await pruneR2Backups({
    accountId: "account-fixture",
    bucket: "barbertheus-backups",
    accessKeyId: "access-fixture",
    secretAccessKey: "secret-fixture",
  }, 30, now, snapshots);
  expect(result).toEqual({ examined: 4, deleted: 2, retained: 2 });
  expect(calls.filter(call => call.method === "DELETE")).toHaveLength(2);
  expect(calls[0].search.indexOf("list-type") < calls[0].search.indexOf("prefix")).toBe(true);
});
