import { describe, it, expect } from "vitest";
import { normalizeRecoveryCode } from "../src/lib/auth/recovery-code-format";
describe("recovery code format", () => {
  it.each([["abcd-2345", "ABCD2345"], [" ABCD2345 ", "ABCD2345"], ["ABCD--2345", null], ["ABCD23456", null], ["ABCI2345", null], ["ABCD2340", null], ["", null]])("normalizes %s", (input, expected) => expect(normalizeRecoveryCode(input!)).toBe(expected));
});
