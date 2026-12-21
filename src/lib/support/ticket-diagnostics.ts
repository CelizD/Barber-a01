import { z } from "zod";

export const ticketDiagnosticsSchema = z.object({
  pageUrl: z.string().max(2048).url().optional(),
  browserInfo: z.string().max(512).optional(),
  viewport: z.object({
    width: z.number().int().min(0).max(32768),
    height: z.number().int().min(0).max(32768),
  }).optional(),
  language: z.string().max(64).optional(),
  timezone: z.string().max(128).optional(),
});

export function sanitizeSupportUrl(value?: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin + url.pathname;
  } catch {
    return null;
  }
}

export function ticketDiagnosticFields(
  diagnostics?: z.infer<typeof ticketDiagnosticsSchema>,
) {
  const pageUrl = sanitizeSupportUrl(diagnostics?.pageUrl);
  const browserInfo = diagnostics?.browserInfo?.trim() || null;
  // Persist only an explicit allowlist; never store arbitrary browser data.
  const diagnosticsJson: Record<string, unknown> = {};
  if (diagnostics?.viewport) diagnosticsJson.viewport = diagnostics.viewport;
  if (diagnostics?.language) diagnosticsJson.language = diagnostics.language;
  if (diagnostics?.timezone) diagnosticsJson.timezone = diagnostics.timezone;
  return { pageUrl, browserInfo, diagnosticsJson };
}
