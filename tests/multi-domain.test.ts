import { describe, expect, it } from "vitest";
import { detectHostSurface, evaluateHostRoutePolicy, type DomainConfig } from "@/lib/security/hosts";

describe("Multi-Subdomain SaaS Architecture (5 surfaces)", () => {
  const DOMAINS: DomainConfig = {
    staffHost: "staff-barber.vorantheus.com",
    bookingHost: "cita-barber.vorantheus.com",
    marketplaceHost: "marketplace-barber.vorantheus.com",
    marketingHost: "barberia.vorantheus.com",
    saasHost: "barber.vorantheus.com",
  };

  it("detects each of the 5 subdomains accurately", () => {
    expect(detectHostSurface("staff-barber.vorantheus.com", DOMAINS)).toBe("staff");
    expect(detectHostSurface("cita-barber.vorantheus.com", DOMAINS)).toBe("booking");
    expect(detectHostSurface("marketplace-barber.vorantheus.com", DOMAINS)).toBe("marketplace");
    expect(detectHostSurface("barberia.vorantheus.com", DOMAINS)).toBe("marketing");
    expect(detectHostSurface("barber.vorantheus.com", DOMAINS)).toBe("saas");
  });

  it("routes cita-barber.vorantheus.com exclusively to client booking flows", () => {
    expect(
      evaluateHostRoutePolicy({
        host: "cita-barber.vorantheus.com",
        pathname: "/vorantheus-club",
        domains: DOMAINS,
      }),
    ).toEqual({ action: "rewrite", isStaff: false, destination: "/b/vorantheus-club" });

    expect(
      evaluateHostRoutePolicy({
        host: "cita-barber.vorantheus.com",
        pathname: "/b/vorantheus-club/walkin",
        domains: DOMAINS,
      }),
    ).toEqual({ action: "allow", isStaff: false });

    expect(
      evaluateHostRoutePolicy({
        host: "cita-barber.vorantheus.com",
        pathname: "/",
        domains: DOMAINS,
      }),
    ).toEqual({
      action: "redirect",
      isStaff: false,
      location: "https://marketplace-barber.vorantheus.com",
    });

    expect(
      evaluateHostRoutePolicy({
        host: "cita-barber.vorantheus.com",
        pathname: "/dashboard/owner",
        domains: DOMAINS,
      }),
    ).toEqual({
      action: "redirect",
      isStaff: false,
      location: "https://barber.vorantheus.com/dashboard/owner",
    });

    const apiBlock = evaluateHostRoutePolicy({
      host: "cita-barber.vorantheus.com",
      pathname: "/api/pos/sales",
      domains: DOMAINS,
    });
    expect(apiBlock.action).toBe("block");
  });

  it("routes marketplace-barber.vorantheus.com to /marketplace and redirects bookings to cita-barber", () => {
    expect(
      evaluateHostRoutePolicy({
        host: "marketplace-barber.vorantheus.com",
        pathname: "/",
        domains: DOMAINS,
      }),
    ).toEqual({ action: "rewrite", isStaff: false, destination: "/marketplace" });

    expect(
      evaluateHostRoutePolicy({
        host: "marketplace-barber.vorantheus.com",
        pathname: "/b/vorantheus-club",
        domains: DOMAINS,
      }),
    ).toEqual({
      action: "redirect",
      isStaff: false,
      location: "https://cita-barber.vorantheus.com/b/vorantheus-club",
    });
  });

  it("keeps barberia.vorantheus.com as commercial landing and barber.vorantheus.com as SaaS app", () => {
    expect(
      evaluateHostRoutePolicy({
        host: "barberia.vorantheus.com",
        pathname: "/",
        domains: DOMAINS,
      }),
    ).toEqual({ action: "allow", isStaff: false });

    expect(
      evaluateHostRoutePolicy({
        host: "barberia.vorantheus.com",
        pathname: "/login",
        domains: DOMAINS,
      }),
    ).toEqual({
      action: "redirect",
      isStaff: false,
      location: "https://barber.vorantheus.com/login",
    });

    expect(
      evaluateHostRoutePolicy({
        host: "barber.vorantheus.com",
        pathname: "/",
        domains: DOMAINS,
      }),
    ).toEqual({ action: "redirect", isStaff: false, location: "/dashboard" });

    expect(
      evaluateHostRoutePolicy({
        host: "barber.vorantheus.com",
        pathname: "/dashboard/owner",
        domains: DOMAINS,
      }),
    ).toEqual({ action: "allow", isStaff: false });
  });
});
