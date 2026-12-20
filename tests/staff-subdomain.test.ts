import { describe, expect, it } from "vitest";
import {
  evaluateHostRoutePolicy,
  isStaffHostname,
  verifyStaffBasicAuth,
} from "@/lib/security/hosts";
import {
  createStaffGateToken,
  verifyStaffGateCredentials,
  verifyStaffGateToken,
} from "@/lib/security/staff-gate";
import { POST as loginPost } from "@/app/api/auth/login/route";

describe("Staff Subdomain Isolation (staff.barber.vorantheus.com)", () => {
  const STAFF_HOST = "staff.barber.vorantheus.com";

  it("detects staff hostnames accurately", () => {
    expect(isStaffHostname("staff.barber.vorantheus.com", STAFF_HOST)).toBe(true);
    expect(isStaffHostname("STAFF.BARBER.VORANTHEUS.COM:443", STAFF_HOST)).toBe(true);
    expect(isStaffHostname("staff-barber.vorantheus.com", null)).toBe(true);
    expect(isStaffHostname("barber.vorantheus.com", STAFF_HOST)).toBe(false);
    expect(isStaffHostname("localhost:3000", null)).toBe(false);
  });

  it("enforces optional Basic Auth gate when STAFF_BASIC_USER and STAFF_BASIC_PASS are configured", () => {
    expect(verifyStaffBasicAuth(null, null, null)).toEqual({
      required: false,
      authorized: true,
    });
    expect(verifyStaffBasicAuth(null, "daniel", "s3cr3t")).toEqual({
      required: true,
      authorized: false,
    });
    const wrongHeader = `Basic ${btoa("daniel:wrong")}`;
    expect(verifyStaffBasicAuth(wrongHeader, "daniel", "s3cr3t")).toEqual({
      required: true,
      authorized: false,
    });
    const malformedHeader = "Basic !!!not-base64!!!";
    expect(verifyStaffBasicAuth(malformedHeader, "daniel", "s3cr3t")).toEqual({
      required: true,
      authorized: false,
    });
    const validHeader = `Basic ${btoa("daniel:s3cr3t")}`;
    expect(verifyStaffBasicAuth(validHeader, "daniel", "s3cr3t\n")).toEqual({
      required: true,
      authorized: true,
    });
  });

  it("validates custom Staff Gate credentials with trimming and signed HMAC cookie tokens", async () => {
    const cfg = { user: " daniel ", pass: "s3cr3t-pass\r\n" };
    expect(verifyStaffGateCredentials("daniel", "s3cr3t-pass", cfg)).toBe(true);
    expect(verifyStaffGateCredentials("daniel", "wrong", cfg)).toBe(false);

    const token = await createStaffGateToken(cfg);
    expect(token).toBeTruthy();
    expect(await verifyStaffGateToken(token, cfg)).toBe(true);
    expect(await verifyStaffGateToken(`${token}tampered`, cfg)).toBe(false);
    expect(await verifyStaffGateToken(null, cfg)).toBe(false);
  });

  it("isolates routes on staff.barber.vorantheus.com to admin/auth only", () => {
    expect(
      evaluateHostRoutePolicy({
        host: STAFF_HOST,
        pathname: "/",
        configuredStaffHost: STAFF_HOST,
      }),
    ).toEqual({ action: "redirect", isStaff: true, location: "/dashboard/admin" });

    expect(
      evaluateHostRoutePolicy({
        host: STAFF_HOST,
        pathname: "/dashboard/admin",
        configuredStaffHost: STAFF_HOST,
      }),
    ).toEqual({ action: "allow", isStaff: true });

    expect(
      evaluateHostRoutePolicy({
        host: STAFF_HOST,
        pathname: "/b/vorantheus-club",
        configuredStaffHost: STAFF_HOST,
      }),
    ).toEqual({ action: "redirect", isStaff: true, location: "/dashboard/admin" });

    const apiBlock = evaluateHostRoutePolicy({
      host: STAFF_HOST,
      pathname: "/api/pos/sales",
      configuredStaffHost: STAFF_HOST,
    });
    expect(apiBlock.action).toBe("block");
  });

  it("redirects /dashboard/admin and blocks /api/admin/* on public domain when STAFF_APP_HOST is set", () => {
    expect(
      evaluateHostRoutePolicy({
        host: "barber.vorantheus.com",
        pathname: "/dashboard/admin",
        configuredStaffHost: STAFF_HOST,
      }),
    ).toEqual({
      action: "redirect",
      isStaff: false,
      location: "https://staff.barber.vorantheus.com/dashboard/admin",
    });

    const apiAdmin = evaluateHostRoutePolicy({
      host: "barber.vorantheus.com",
      pathname: "/api/admin/tenants",
      configuredStaffHost: STAFF_HOST,
    });
    expect(apiAdmin.action).toBe("block");

    expect(
      evaluateHostRoutePolicy({
        host: "barber.vorantheus.com",
        pathname: "/b/vorantheus-club",
        configuredStaffHost: STAFF_HOST,
      }),
    ).toEqual({ action: "allow", isStaff: false });
  });

  it("rejects non-SUPER_ADMIN login attempts on staff.barber.vorantheus.com with a generic 401", async () => {
    const req = new Request("https://staff.barber.vorantheus.com/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: STAFF_HOST,
      },
      body: JSON.stringify({
        email: "owner@vorantheus.com",
        password: "Owner123!",
      }),
    });

    const res = await loginPost(req);
    expect(res.status).toBe(401);
  });
});
