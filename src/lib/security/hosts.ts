export function normalizeHost(hostHeader: string | null | undefined): string {
  if (!hostHeader) return "";
  return hostHeader.trim().toLowerCase().split(":")[0] ?? "";
}

export function getConfiguredStaffHost(): string | null {
  const configured = process.env.STAFF_APP_HOST?.trim().toLowerCase();
  return configured ? normalizeHost(configured) : null;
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
  return host.startsWith("staff.");
}

export type HostPolicyDecision =
  | { action: "allow"; isStaff: boolean }
  | { action: "redirect"; isStaff: boolean; location: string }
  | { action: "block"; isStaff: boolean; status: number; message: string };

const STAFF_ALLOWED_PREFIXES = [
  "/dashboard/admin",
  "/login",
  "/api/admin",
  "/api/auth",
  "/api/health",
  "/api/push",
  "/_next",
  "/icons",
  "/icon.svg",
  "/manifest.webmanifest",
  "/sw.js",
  "/favicon.ico",
];

export function evaluateHostRoutePolicy(params: {
  host: string | null | undefined;
  pathname: string;
  configuredStaffHost?: string | null;
}): HostPolicyDecision {
  const staffHost =
    params.configuredStaffHost !== undefined
      ? params.configuredStaffHost
      : getConfiguredStaffHost();
  const isStaff = isStaffHostname(params.host, staffHost);
  const { pathname } = params;

  if (isStaff) {
    if (pathname === "/" || pathname === "/dashboard") {
      return { action: "redirect", isStaff: true, location: "/dashboard/admin" };
    }

    const allowed = STAFF_ALLOWED_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    );

    if (!allowed) {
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

  // Public / tenant domain: isolate admin surface when STAFF_APP_HOST is configured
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

  return { action: "allow", isStaff: false };
}
