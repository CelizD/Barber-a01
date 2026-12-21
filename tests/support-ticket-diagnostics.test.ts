import { describe, expect, it } from "vitest";
import { sanitizeSupportUrl, ticketDiagnosticFields, ticketDiagnosticsSchema } from "@/lib/support/ticket-diagnostics";

describe("support diagnostics privacy", () => {
  it("removes credentials, query parameters and fragment from the page URL", () => {
    expect(sanitizeSupportUrl("https://user:secret@example.com/dashboard?token=private#secret")).toBe("https://example.com/dashboard");
  });
  it("rejects unsupported schemes and malformed URLs", () => {
    expect(sanitizeSupportUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeSupportUrl("invalid")).toBeNull();
  });
  it("keeps allowed diagnostics while dropping arbitrary fields", () => {
    const parsed = ticketDiagnosticsSchema.parse({
      pageUrl: "https://example.com/dashboard?session=private",
      browserInfo: "Browser",
      viewport: { width: 1280, height: 720 },
      language: "es-MX",
      timezone: "America/Tijuana",
      cookies: "secret",
      token: "secret",
    });
    expect(ticketDiagnosticFields(parsed)).toEqual({
      pageUrl: "https://example.com/dashboard",
      browserInfo: "Browser",
      diagnosticsJson: { viewport: { width: 1280, height: 720 }, language: "es-MX", timezone: "America/Tijuana" },
    });
  });
  it("supports tickets without diagnostics", () => {
    expect(ticketDiagnosticFields()).toEqual({ pageUrl: null, browserInfo: null, diagnosticsJson: {} });
  });
  it("bounds viewport and diagnostic strings", () => {
    expect(ticketDiagnosticsSchema.safeParse({ browserInfo: "a".repeat(513) }).success).toBe(false);
    expect(ticketDiagnosticsSchema.safeParse({ viewport: { width: -1, height: 10 } }).success).toBe(false);
  });
});
