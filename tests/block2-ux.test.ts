import { describe, expect, it } from "vitest";
import QRCode from "qrcode";
import { buildTotpUri } from "@/lib/auth/totp";
import { POST as loginPost } from "@/app/api/auth/login/route";

describe("Block 2 UX: 2FA QR generation and Client Portal auth", () => {
  it("generates a scannable PNG data URL QR code for Super Admin TOTP URI", async () => {
    const uri = buildTotpUri("JBSWY3DPEHPK3PXP", "admin@vorantheus.com");
    expect(uri).toContain("otpauth://totp/");
    const dataUrl = await QRCode.toDataURL(uri);
    expect(dataUrl.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("authenticates demo CLIENT user for /dashboard/client portal", async () => {
    const req = new Request("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "cliente@vorantheus.com",
        password: "Client123!",
      }),
    });

    const res = await loginPost(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("AUTHENTICATED");
    expect(body.user.role).toBe("CLIENT");
  });
});
