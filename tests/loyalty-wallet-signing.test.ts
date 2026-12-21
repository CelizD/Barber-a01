import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, generateKeyPairSync } from "node:crypto";
import { jwtVerify } from "jose";
import { it, expect, vi } from "vitest";
import { applePass, googlePass } from "@/modules/loyalty/wallet";
it("signs a local pkpass and Google save token with generated test keys", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bt-wallet-test-")),
    p = {
      id: "test-card",
      shopName: "Test Shop",
      balance: 7,
      url: "https://example.invalid/dashboard/client",
    };
  try {
    for (const name of ["leaf", "chain"])
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-subj",
          "/CN=" + name,
          "-keyout",
          join(dir, name + ".key"),
          "-out",
          join(dir, name + ".crt"),
          "-days",
          "1",
        ],
        { stdio: "ignore" },
      );
    for (const [k, v] of Object.entries({
      LOYALTY_WALLET_ENABLED: "true",
      APP_URL: "https://example.invalid",
      APPLE_WALLET_PASS_TYPE_ID: "pass.example",
      APPLE_WALLET_TEAM_ID: "TESTTEAM",
      APPLE_WALLET_CERT_PEM: readFileSync(join(dir, "leaf.crt"), "utf8"),
      APPLE_WALLET_KEY_PEM: readFileSync(join(dir, "leaf.key"), "utf8"),
      APPLE_WALLET_WWDR_PEM: readFileSync(join(dir, "chain.crt"), "utf8"),
    }))
      vi.stubEnv(k, v);
    const update = {
      authenticationToken: "a".repeat(64),
      webServiceURL: "https://example.invalid/api/wallet/apple",
      active: true,
    };
    const b = await applePass(p, update);
    const files: Record<string, Buffer> = {};
    let offset = 0;
    while (b.readUInt32LE(offset) === 0x04034b50) {
      const size = b.readUInt32LE(offset + 18),
        n = b.readUInt16LE(offset + 26),
        ex = b.readUInt16LE(offset + 28),
        start = offset + 30 + n + ex;
      files[b.subarray(offset + 30, offset + 30 + n).toString()] = b.subarray(start, start + size);
      offset = start + size;
    }
    expect(JSON.parse(files["pass.json"].toString())).toMatchObject({
      authenticationToken: update.authenticationToken,
      webServiceURL: update.webServiceURL,
      voided: false,
    });
    const manifest = JSON.parse(files["manifest.json"].toString());
    for (const [name, digest] of Object.entries(manifest))
      expect(createHash("sha1").update(files[name]).digest("hex")).toBe(digest);
    writeFileSync(join(dir, "manifest.json"), files["manifest.json"]);
    writeFileSync(join(dir, "signature"), files.signature);
    execFileSync(
      "openssl",
      [
        "cms",
        "-verify",
        "-binary",
        "-inform",
        "DER",
        "-in",
        join(dir, "signature"),
        "-content",
        join(dir, "manifest.json"),
        "-noverify",
        "-out",
        join(dir, "verified"),
      ],
      { stdio: "ignore" },
    );
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    for (const [k, v] of Object.entries({
      GOOGLE_WALLET_ISSUER_ID: "123",
      GOOGLE_WALLET_CLASS_ID: "123.test",
      GOOGLE_WALLET_SERVICE_EMAIL: "fake@example.invalid",
      GOOGLE_WALLET_PRIVATE_KEY: keys.privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString(),
    }))
      vi.stubEnv(k, v);
    const url = await googlePass(p),
      token = url.split("/").at(-1)!;
    const result = await jwtVerify(token, keys.publicKey, {
      audience: "google",
      issuer: "fake@example.invalid",
      algorithms: ["RS256"],
    });
    expect(result.payload.typ).toBe("savetowallet");
    expect(result.payload.payload).toMatchObject({
      loyaltyObjects: [{ id: "123.bt_test-card", classId: "123.test" }],
    });
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
