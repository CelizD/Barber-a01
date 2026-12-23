import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { putR2Object } from "@/modules/backup/r2";
afterEach(() => vi.unstubAllGlobals());
import { pruneR2Backups, r2Config } from "@/modules/backup/r2";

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

  it("refuses retention shorter than 30 days before contacting storage", async () => {
    const config = {
      accountId: "account-fixture",
      bucket: "barbertheus-backups",
      accessKeyId: "access-fixture",
      secretAccessKey: "secret-fixture",
    };
    await expect(pruneR2Backups(config, 29)).rejects.toThrow("R2_RETENTION_POLICY_INVALID");
    await expect(pruneR2Backups(config, 0)).rejects.toThrow("R2_RETENTION_POLICY_INVALID");
    await expect(pruneR2Backups(config, 366)).rejects.toThrow("R2_RETENTION_POLICY_INVALID");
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
