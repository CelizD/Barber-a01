import { describe, it, expect } from "vitest";
import { isSafeSupportAttachment } from "../src/lib/support/input";
describe("support attachment policy", () => {
  it.each([["", true], ["https://example.com/a", true], ["http://example.com", false], ["javascript:alert(1)", false], ["https://a:b@example.com", false], ["not-url", false], ["https://example.com/a b", false]])("validates %s", (value, expected) => {
    expect(isSafeSupportAttachment(value as string)).toBe(expected);
  });
});
