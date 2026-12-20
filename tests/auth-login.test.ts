import { describe, expect, it } from "vitest";
import { POST as loginPost } from "@/app/api/auth/login/route";

describe("Auth Login API Route", () => {
  it("authenticates demo OWNER and sets HttpOnly session cookie usable over HTTP localhost", async () => {
    const req = new Request("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "owner@vorantheus.com",
        password: "Owner123!",
      }),
    });

    const res = await loginPost(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("AUTHENTICATED");
    expect(body.user.role).toBe("OWNER");

    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("vorantheus_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).not.toContain("Secure");
  });

  it("challenges SUPER_ADMIN with 2FA TOTP", async () => {
    const req = new Request("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@vorantheus.com",
        password: "Admin123!",
      }),
    });

    const res = await loginPost(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("REQUIRES_2FA");
    expect(res.headers.get("set-cookie") ?? "").toContain("vorantheus_2fa_challenge=");
  });

  it("rejects wrong password with 401", async () => {
    const req = new Request("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "owner@vorantheus.com",
        password: "WrongPassword!",
      }),
    });

    const res = await loginPost(req);
    expect(res.status).toBe(401);
  });
});
