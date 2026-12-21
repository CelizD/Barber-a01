import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  role: vi.fn(),
  staff: vi.fn(),
  overview: vi.fn(),
  start: vi.fn(),
  portal: vi.fn(),
  fiscal: vi.fn(),
  replay: vi.fn(),
  refund: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ requireRole: mocks.role }));
vi.mock("@/lib/security/staff-rbac", () => ({ requireStaffPermission: mocks.staff }));
vi.mock("@/modules/billing/stripe-billing", () => ({
  ownerBillingOverview: mocks.overview,
  startStripeBilling: mocks.start,
  createBillingPortal: mocks.portal,
  saveFiscalReceiver: mocks.fiscal,
  replayStripeEvent: mocks.replay,
  requestStripeTestRefund: mocks.refund,
}));
import { GET, POST } from "@/app/api/tenant/billing/route";
import { POST as staffPost } from "@/app/api/admin/billing/stripe/route";
const session = { tenantId: "tenant-A", sub: "owner-A", role: "OWNER" };
function req(body: object, origin = "http://localhost", path = "/api/tenant/billing") {
  return new Request("http://localhost" + path, {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.role.mockResolvedValue({ session });
  mocks.staff.mockResolvedValue({ session: { sub: "staff" } });
  mocks.overview.mockResolvedValue({ invoices: [] });
  mocks.start.mockResolvedValue({ url: "https://checkout.stripe.com/test" });
  mocks.portal.mockResolvedValue({ url: "https://billing.stripe.com/test" });
  mocks.refund.mockResolvedValue({ status: "succeeded" });
});
describe("F02.12 billing route boundaries", () => {
  it("derives tenant solely from authenticated session, ignores foreign tenant payload", async () => {
    expect(
      (
        await POST(
          req({
            action: "checkout",
            consent: true,
            amountCents: 49900,
            cycle: "MONTHLY",
            tenantId: "tenant-B",
          }),
        )
      ).status,
    ).toBe(200);
    expect(mocks.start).toHaveBeenCalledWith("tenant-A", "owner-A", 49900, "MONTHLY");
    expect((await GET()).status).toBe(200);
    expect(mocks.overview).toHaveBeenCalledWith("tenant-A");
  });
  it("rejects Staff impersonation for billing and fiscal data", async () => {
    mocks.role.mockResolvedValue({ session: { ...session, impersonatedByAdminId: "staff" } });
    expect((await GET()).status).toBe(403);
    expect((await POST(req({ action: "portal" }))).status).toBe(403);
    expect(mocks.portal).not.toHaveBeenCalled();
    expect(mocks.overview).not.toHaveBeenCalled();
  });
  it("requires exact origin, explicit consent and valid quote", async () => {
    expect((await POST(req({ action: "portal" }, "http://other.local"))).status).toBe(403);
    expect(
      (
        await POST(
          req({ action: "checkout", consent: false, amountCents: 49900, cycle: "MONTHLY" }),
        )
      ).status,
    ).toBe(400);
    expect(
      (await POST(req({ action: "checkout", consent: true, amountCents: -1, cycle: "MONTHLY" })))
        .status,
    ).toBe(400);
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.portal).not.toHaveBeenCalled();
  });
  it("denies refund to an operator without billing permission", async () => {
    mocks.staff.mockResolvedValue({ error: new Response(null, { status: 403 }) });
    expect(
      (
        await staffPost(
          req(
            {
              action: "refund",
              invoiceId: "00000000-0000-4000-8000-000000000001",
              amountCents: 49900,
              confirm: true,
            },
            "http://localhost",
            "/api/admin/billing/stripe",
          ),
        )
      ).status,
    ).toBe(403);
    expect(mocks.refund).not.toHaveBeenCalled();
  });
});
