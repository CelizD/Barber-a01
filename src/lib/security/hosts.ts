export function normalizeHost(hostHeader: string | null | undefined): string {
  if (!hostHeader) return "";
  return hostHeader.trim().toLowerCase().split(":")[0] ?? "";
}

function readEnvHost(envName: string): string | null {
  const raw = process.env[envName]?.trim().toLowerCase();
  if (!raw) return null;
  const cleaned = raw.replace(/^https?:\/\//, "").split("/")[0] ?? "";
  return cleaned ? normalizeHost(cleaned) : null;
}

export function getConfiguredStaffHost(): string | null {
  return readEnvHost("STAFF_APP_HOST");
}

export function getConfiguredBookingHost(): string | null {
  return readEnvHost("BOOKING_APP_HOST");
}

export function getConfiguredMarketplaceHost(): string | null {
  return readEnvHost("MARKETPLACE_APP_HOST");
}

export function getConfiguredMarketingHost(): string | null {
  return readEnvHost("MARKETING_APP_HOST");
}

export function getConfiguredSaasHost(): string | null {
  return readEnvHost("SAAS_APP_HOST") ?? readEnvHost("APP_URL");
}

export type HostSurface = "staff" | "booking" | "marketplace" | "marketing" | "saas";

export interface DomainConfig {
  staffHost?: string | null;
  bookingHost?: string | null;
  marketplaceHost?: string | null;
  marketingHost?: string | null;
  saasHost?: string | null;
}

export function isStaffHostname(
  hostHeader: string | null | undefined,
  configuredStaffHost?: string | null,
): boolean {
  const host = normalizeHost(hostHeader);
  if (!host) return false;
  const staffHost =
    configuredStaffHost !== undefined ? configuredStaffHost : getConfiguredStaffHost();
  // When STAFF_APP_HOST is configured it is the single source of truth.
  if (staffHost) return host === normalizeHost(staffHost);
  return host.startsWith("staff.") || host.startsWith("staff-");
}

export function detectHostSurface(
  hostHeader: string | null | undefined,
  config?: DomainConfig,
): HostSurface {
  const host = normalizeHost(hostHeader);
  if (!host) return "saas";

  const staffHost =
    config?.staffHost !== undefined ? config.staffHost : getConfiguredStaffHost();
  if (isStaffHostname(host, staffHost)) return "staff";

  const bookingHost =
    config?.bookingHost !== undefined ? config.bookingHost : getConfiguredBookingHost();
  if (bookingHost && host === normalizeHost(bookingHost)) return "booking";
  if (
    !bookingHost &&
    (host.startsWith("cita.") ||
      host.startsWith("cita-") ||
      host.startsWith("citas.") ||
      host.startsWith("citas-"))
  ) {
    return "booking";
  }

  const marketplaceHost =
    config?.marketplaceHost !== undefined
      ? config.marketplaceHost
      : getConfiguredMarketplaceHost();
  if (marketplaceHost && host === normalizeHost(marketplaceHost)) return "marketplace";
  if (
    !marketplaceHost &&
    (host.startsWith("marketplace.") || host.startsWith("marketplace-"))
  ) {
    return "marketplace";
  }

  const marketingHost =
    config?.marketingHost !== undefined
      ? config.marketingHost
      : getConfiguredMarketingHost();
  if (marketingHost && host === normalizeHost(marketingHost)) return "marketing";
  if (!marketingHost && host.startsWith("barberia.")) {
    return "marketing";
  }

  return "saas";
}

function constantTimeEquals(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function verifyStaffBasicAuth(
  authorizationHeader: string | null | undefined,
  expectedUser?: string | null,
  expectedPass?: string | null,
): { required: boolean; authorized: boolean } {
  const user =
    expectedUser !== undefined ? expectedUser?.trim() : process.env.STAFF_BASIC_USER?.trim();
  const pass =
    expectedPass !== undefined ? expectedPass?.trim() : process.env.STAFF_BASIC_PASS?.trim();

  if (!user || !pass) {
    return { required: false, authorized: true };
  }

  if (!authorizationHeader || !/^basic\s+/i.test(authorizationHeader)) {
    return { required: true, authorized: false };
  }

  try {
    const encoded = authorizationHeader.replace(/^basic\s+/i, "").trim();
    const decoded = atob(encoded);
    const separatorIdx = decoded.indexOf(":");
    if (separatorIdx === -1) {
      return { required: true, authorized: false };
    }
    const providedUser = decoded.slice(0, separatorIdx).trim();
    const providedPass = decoded.slice(separatorIdx + 1).trim();
    const userMatch = constantTimeEquals(providedUser, user);
    const passMatch = constantTimeEquals(providedPass, pass);
    return { required: true, authorized: userMatch && passMatch };
  } catch {
    return { required: true, authorized: false };
  }
}

export type HostPolicyDecision =
  | { action: "allow"; isStaff: boolean }
  | { action: "rewrite"; isStaff: boolean; destination: string }
  | { action: "redirect"; isStaff: boolean; location: string }
  | { action: "block"; isStaff: boolean; status: number; message: string };

const ASSET_PREFIXES = [
  "/_next",
  "/icons",
  "/icon.svg",
  "/manifest.webmanifest",
  "/sw.js",
  "/favicon.ico",
];

const STAFF_ALLOWED_PREFIXES = [
  "/dashboard/admin",
  "/login",
  "/staff-gate",
  "/api/staff/gate",
  "/api/admin",
  "/api/auth",
  "/api/health",
  "/api/push",
  ...ASSET_PREFIXES,
];

const BOOKING_ALLOWED_PREFIXES = [
  "/b",
  "/receipt",
  "/marketplace",
  "/api/public",
  "/api/client",
  "/api/receipts",
  "/api/push",
  "/api/health",
  ...ASSET_PREFIXES,
];

const MARKETPLACE_ALLOWED_PREFIXES = [
  "/marketplace",
  "/api/public",
  "/api/client",
  "/api/health",
  ...ASSET_PREFIXES,
];

function matchesPrefix(pathname: string, prefixes: string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export function evaluateHostRoutePolicy(params: {
  host: string | null | undefined;
  pathname: string;
  configuredStaffHost?: string | null;
  domains?: DomainConfig;
}): HostPolicyDecision {
  const staffHost =
    params.configuredStaffHost !== undefined
      ? params.configuredStaffHost
      : params.domains?.staffHost !== undefined
        ? params.domains.staffHost
        : getConfiguredStaffHost();
  const bookingHost =
    params.domains?.bookingHost !== undefined
      ? params.domains.bookingHost
      : getConfiguredBookingHost();
  const marketplaceHost =
    params.domains?.marketplaceHost !== undefined
      ? params.domains.marketplaceHost
      : getConfiguredMarketplaceHost();
  const marketingHost =
    params.domains?.marketingHost !== undefined
      ? params.domains.marketingHost
      : getConfiguredMarketingHost();
  const saasHost =
    params.domains?.saasHost !== undefined ? params.domains.saasHost : getConfiguredSaasHost();

  const surface = detectHostSurface(params.host, {
    staffHost,
    bookingHost,
    marketplaceHost,
    marketingHost,
    saasHost,
  });
  const { pathname } = params;

  // Apply the Staff API boundary on EVERY other surface, including marketing.
  if (staffHost && surface !== "staff" && matchesPrefix(pathname, ["/api/admin", "/api/staff/gate", "/api/auth/2fa"])) {
    return { action: "block", isStaff: false, status: 403, message: "API exclusiva del subdominio Staff" };
  }

  // 1. STAFF SUBDOMAIN (staff-barber.vorantheus.com)
  if (surface === "staff") {
    if (pathname === "/" || pathname === "/dashboard") {
      return { action: "redirect", isStaff: true, location: "/dashboard/admin" };
    }

    if (!matchesPrefix(pathname, STAFF_ALLOWED_PREFIXES)) {
      if (pathname.startsWith("/api/")) {
        return {
          action: "block",
          isStaff: true,
          status: 403,
          message: "Ruta API no disponible en el subdominio Staff",
        };
      }
      return { action: "redirect", isStaff: true, location: "/dashboard/admin" };
    }

    return { action: "allow", isStaff: true };
  }

  // 2. MARKETPLACE SUBDOMAIN (marketplace-barber.vorantheus.com)
  if (surface === "marketplace") {
    if (pathname === "/") {
      return { action: "rewrite", isStaff: false, destination: "/marketplace" };
    }
    if (pathname === "/b" || pathname.startsWith("/b/")) {
      if (bookingHost) {
        return {
          action: "redirect",
          isStaff: false,
          location: `https://${normalizeHost(bookingHost)}${pathname}`,
        };
      }
      return { action: "allow", isStaff: false };
    }
    if (
      pathname === "/login" ||
      pathname === "/clientes" ||
      pathname === "/dashboard" ||
      pathname.startsWith("/dashboard/")
    ) {
      return {
        action: "redirect",
        isStaff: false,
        location: saasHost ? `https://${normalizeHost(saasHost)}${pathname}` : "/marketplace",
      };
    }
    if (!matchesPrefix(pathname, MARKETPLACE_ALLOWED_PREFIXES)) {
      if (pathname.startsWith("/api/")) {
        return {
          action: "block",
          isStaff: false,
          status: 403,
          message: "Ruta API no disponible en el Marketplace",
        };
      }
      return { action: "redirect", isStaff: false, location: "/" };
    }
    return { action: "allow", isStaff: false };
  }

  // 3. BOOKING / CITAS SUBDOMAIN (cita-barber.vorantheus.com)
  if (surface === "booking") {
    if (pathname === "/") {
      if (marketplaceHost) {
        return {
          action: "redirect",
          isStaff: false,
          location: `https://${normalizeHost(marketplaceHost)}`,
        };
      }
      return { action: "rewrite", isStaff: false, destination: "/marketplace" };
    }
    if (
      pathname === "/login" ||
      pathname === "/clientes" ||
      pathname === "/dashboard" ||
      pathname.startsWith("/dashboard/")
    ) {
      return {
        action: "redirect",
        isStaff: false,
        location: saasHost ? `https://${normalizeHost(saasHost)}${pathname}` : "/",
      };
    }
    if (pathname.startsWith("/api/")) {
      if (matchesPrefix(pathname, BOOKING_ALLOWED_PREFIXES)) {
        return { action: "allow", isStaff: false };
      }
      return {
        action: "block",
        isStaff: false,
        status: 403,
        message: "Ruta API no disponible en el portal de citas",
      };
    }
    if (matchesPrefix(pathname, BOOKING_ALLOWED_PREFIXES)) {
      return { action: "allow", isStaff: false };
    }
    // Pretty short URLs: cita-barber.vorantheus.com/vorantheus-club -> /b/vorantheus-club
    return { action: "rewrite", isStaff: false, destination: `/b${pathname}` };
  }

  // 4. MARKETING / COMMERCIAL LANDING SUBDOMAIN (barberia.vorantheus.com)
  if (surface === "marketing") {
    if (pathname === "/dashboard/admin" || pathname.startsWith("/dashboard/admin/")) {
      if (staffHost) {
        return {
          action: "redirect",
          isStaff: false,
          location: `https://${normalizeHost(staffHost)}${pathname}`,
        };
      }
    }
    if (
      pathname === "/login" ||
      pathname === "/clientes" ||
      pathname === "/dashboard" ||
      pathname.startsWith("/dashboard/")
    ) {
      if (saasHost && normalizeHost(saasHost) !== normalizeHost(params.host)) {
        return {
          action: "redirect",
          isStaff: false,
          location: `https://${normalizeHost(saasHost)}${pathname}`,
        };
      }
    }
    if (pathname === "/marketplace" && marketplaceHost) {
      return {
        action: "redirect",
        isStaff: false,
        location: `https://${normalizeHost(marketplaceHost)}`,
      };
    }
    if ((pathname === "/b" || pathname.startsWith("/b/")) && bookingHost) {
      return {
        action: "redirect",
        isStaff: false,
        location: `https://${normalizeHost(bookingHost)}${pathname}`,
      };
    }
    return { action: "allow", isStaff: false };
  }

  // 5. SAAS APP SUBDOMAIN (barber.vorantheus.com / default)
  if (staffHost) {
    if (pathname === "/dashboard/admin" || pathname.startsWith("/dashboard/admin/")) {
      return {
        action: "redirect",
        isStaff: false,
        location: `https://${normalizeHost(staffHost)}${pathname}`,
      };
    }
    if (pathname === "/api/admin" || pathname.startsWith("/api/admin/")) {
      return {
        action: "block",
        isStaff: false,
        status: 403,
        message: "El panel administrativo solo está disponible en el subdominio Staff",
      };
    }
  }

  // When commercial landing has its own MARKETING_APP_HOST, keep barber.vorantheus.com focused on the SaaS app
  if (marketingHost && pathname === "/") {
    return { action: "redirect", isStaff: false, location: "/dashboard" };
  }

  return { action: "allow", isStaff: false };
}
