import { describe, expect, it } from "vitest";
import { auditProductionEnv } from "../scripts/production-env-audit";

const status = (env: Record<string, string>, variable: string) =>
  auditProductionEnv(env).find((row) => row.variable === variable)?.status;
describe("production environment preflight", () => {
  it("reports essential missing configuration and does not treat absent flags as verified", () => {
    expect(status({}, "DATABASE_URL")).toBe("MISSING");
    expect(status({}, "SAAS_STRIPE_BILLING_TEST_ENABLED")).toBe("REVIEW");
  });
  it("rejects enabled test billing, local DB, insecure TLS, and worker keys on web host", () => {
    expect(
      status({ SAAS_STRIPE_BILLING_TEST_ENABLED: "true" }, "SAAS_STRIPE_BILLING_TEST_ENABLED"),
    ).toBe("BLOCK");
    expect(status({ DATABASE_URL: "postgresql://x:x@127.0.0.1/db" }, "DATABASE_URL")).toBe("BLOCK");
    expect(
      status(
        { DATABASE_URL: "postgresql://x:x@example.invalid/db?sslmode=disable" },
        "DATABASE_URL",
      ),
    ).toBe("BLOCK");
    expect(status({ DATABASE_URL: "postgresql://x:x@example.invalid/db" }, "DATABASE_URL")).toBe(
      "BLOCK",
    );
    expect(
      status({ DATABASE_URL: "postgresql://x:x@db.example.supabase.co/db" }, "DATABASE_URL"),
    ).toBe("OK");
    expect(status({ BACKUP_ENCRYPTION_KEY: "fixture-only" }, "BACKUP_ENCRYPTION_KEY")).toBe(
      "BLOCK",
    );
  });
  it("never includes the supplied secret values in output", () => {
    const marker = "fixture-sensitive-value-do-not-print";
    const rows = auditProductionEnv({
      JWT_SECRET: marker,
      ENCRYPTION_KEY: marker,
      BACKUP_DATABASE_URL: marker,
    });
    expect(JSON.stringify(rows)).not.toContain(marker);
    expect(rows.find((row) => row.variable === "JWT_SECRET")?.status).toBe("OK");
  });
  it("blocks unapproved Wallet activation, invalid partial credentials and public signing keys", () => {
    for (const [flag, safe, unsafe] of [
      ["LOYALTY_WALLET_ENABLED", "false", "true"],
      ["GOOGLE_WALLET_SYNC_MODE", "disabled", "live"],
      ["LOYALTY_SCHEDULES_ENABLED", "false", "true"],
    ]) {
      expect(status({}, flag)).toBe("REVIEW");
      expect(status({ [flag]: safe }, flag)).toBe("OK");
      expect(status({ [flag]: unsafe }, flag)).toBe("BLOCK");
    }
    const marker = "secret-fixture-do-not-publish";
    expect(status({ GOOGLE_WALLET_PRIVATE_KEY: marker }, "GOOGLE_WALLET_CONFIG")).toBe("BLOCK");
    expect(
      status(
        { NEXT_PUBLIC_GOOGLE_WALLET_PRIVATE_KEY: marker },
        "NEXT_PUBLIC_GOOGLE_WALLET_PRIVATE_KEY",
      ),
    ).toBe("BLOCK");
    expect(JSON.stringify(auditProductionEnv({ GOOGLE_WALLET_PRIVATE_KEY: marker }))).not.toContain(
      marker,
    );
  });
  it("accepts explicit false and production HTTPS structure without asserting connectivity", () => {
    expect(status({ SAAS_BILLING_ENABLED: "false" }, "SAAS_BILLING_ENABLED")).toBe("OK");
    expect(status({ APP_URL: "https://barber.vorantheus.com" }, "APP_URL")).toBe("OK");
    expect(status({ APP_URL: "http://barber.vorantheus.com" }, "APP_URL")).toBe("BLOCK");
  });
});
