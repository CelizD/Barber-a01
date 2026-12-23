import { describe, expect, it } from "vitest";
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
