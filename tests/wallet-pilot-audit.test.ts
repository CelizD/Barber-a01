import { expect, it, vi } from "vitest";
import {
  classifyWalletPilot,
  localWalletAuditDatabase,
  readWalletPilotAudit,
  validateWalletPilotScope,
  type WalletPilotCounts,
} from "../scripts/wallet-pilot-audit";
const empty: WalletPilotCounts = {
  scoped: 0,
  restoreQuarantined: 0,
  confirmedActive: 0,
  identityMismatch: 0,
  foreignObligations: 0,
  pending: 0,
  processing: 0,
  failed: 0,
  due: 0,
  expiredLeases: 0,
  overdueRevocations: 0,
  unknownRevocationAge: 0,
  uncertainWrites: 0,
  incompleteConfirmation: 0,
  stateMismatch: 0,
  balanceMismatch: 0,
  invalidStructure: 0,
};
it("does not treat an empty queue or a healthy local snapshot as provider certification", () => {
  expect(classifyWalletPilot(empty).status).toBe("NO_EVIDENCE");
  expect(classifyWalletPilot({ ...empty, scoped: 1 }).status).toBe("NO_EVIDENCE");
  expect(classifyWalletPilot({ ...empty, scoped: 2, confirmedActive: 1 })).toMatchObject({
    status: "LOCAL_READY",
    blockers: [],
    providerAvailability: "UNKNOWN",
    providerContacted: false,
    productionAuthorized: false,
  });
  for (const key of Object.keys(empty).filter((k) => !["scoped", "confirmedActive"].includes(k)))
    expect(
      classifyWalletPilot({ ...empty, scoped: 2, confirmedActive: 1, [key]: 1 }),
    ).toMatchObject({
      status: "NO_GO",
      blockers: [key],
    });
});
it("rejects invalid scopes before SQL and binds valid scope values without revealing them", async () => {
  const query = vi.fn().mockResolvedValue({ rows: [empty] });
  for (const scope of [
    { issuer: "", classId: "1.example" },
    { issuer: "123", classId: "1234.example" },
    { issuer: "123", classId: "123.'; DROP TABLE test;--" },
    { issuer: "123", classId: "123." },
  ]) {
    expect(() => validateWalletPilotScope(scope)).toThrow("WALLET_AUDIT_SCOPE_INVALID");
    await expect(readWalletPilotAudit({ query }, scope)).rejects.toThrow();
  }
  expect(query).not.toHaveBeenCalled();
  const scope = { issuer: "123", classId: "123.fixture" };
  const result = await readWalletPilotAudit({ query }, scope);
  expect(query).toHaveBeenCalledWith(
    expect.objectContaining({ values: ["123", "123.fixture"], query_timeout: 6000 }),
  );
  expect(JSON.stringify(result)).not.toContain(scope.classId);
});

it("fails closed on missing or malformed counts and returns only aggregate fields", () => {
  for (const counts of [
    { ...empty, scoped: 1, confirmedActive: 2 },
    { ...empty, due: -1 },
    { ...empty, due: NaN },
    { ...empty, processing: undefined },
  ])
    expect(() => classifyWalletPilot(counts as WalletPilotCounts)).toThrow(
      "WALLET_AUDIT_INVALID_SNAPSHOT",
    );
  const extra = { ...empty, scoped: 1, confirmedActive: 1, email: "private-fixture" };
  expect(JSON.stringify(classifyWalletPilot(extra))).not.toContain(extra.email);
});

it("limits restored-copy auditing to explicitly confirmed disposable loopback names", () => {
  const confirmation = "DISPOSABLE_LOCAL_DATABASE";
  for (const raw of [
    "postgresql://fixture:local@127.0.0.1:55432/barber_restore_fixture",
    "postgresql://fixture:local@127.0.0.1:55432/barber_perf_fixture",
  ])
    expect(localWalletAuditDatabase(raw, confirmation)).toBe(raw);
  for (const raw of [
    "postgresql://example.invalid/barber_restore_fixture",
    "postgresql://127.0.0.1/barber_restore_fixture",
    "postgresql://fixture:local@127.0.0.1/barber_restore_fixture",
    "postgresql://fixture:local@127.0.0.1:55432/production",
    "postgresql://fixture:local@127.0.0.1:55432/barber_restore_fixture?host=external.invalid",
    "postgresql://fixture:local@127.0.0.1:55432/barber_restore_fixture#fragment",
  ])
    expect(() => localWalletAuditDatabase(raw, confirmation)).toThrow();
  expect(() =>
    localWalletAuditDatabase(
      "postgresql://fixture:local@127.0.0.1:55432/barber_restore_fixture",
      undefined,
    ),
  ).toThrow();
});
