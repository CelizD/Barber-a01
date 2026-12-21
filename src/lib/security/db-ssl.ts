export function shouldUseDbSsl(url: string): boolean {
  if (process.env.DATABASE_SSL === "true") return true;
  if (process.env.DATABASE_SSL === "false") return false;
  return (
    url.includes("supabase.co") ||
    url.includes("supabase.com") ||
    /sslmode=(?:require|verify-ca|verify-full|prefer|no-verify)(?:&|$)/i.test(url)
  );
}

export function sanitizeConnectionString(url: string, useSsl: boolean): string {
  if (!useSsl) return url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete("sslmode");
    return parsed.toString();
  } catch {
    return url;
  }
}

export function resolveDbSslConfig(url: string):
  | { ca?: string; rejectUnauthorized: boolean }
  | undefined {
  if (!shouldUseDbSsl(url)) return undefined;
  const rawCa = process.env.DATABASE_SSL_CA?.trim();
  if (rawCa) {
    const ca = rawCa.includes("BEGIN CERTIFICATE")
      ? rawCa.replace(/\\n/g, "\n")
      : Buffer.from(rawCa, "base64").toString("utf8");
    return { ca, rejectUnauthorized: true };
  }
  return { rejectUnauthorized: true };
}
