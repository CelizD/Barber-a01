import { expect, test } from "@playwright/test";

test("protected API routes deny anonymous visitors", async ({ request }) => {
  for (const path of ["/api/appointments","/api/clients","/api/barbers","/api/team/permissions","/api/tenant/audit-logs","/api/tenant/plan","/api/pos/sales","/api/payroll","/api/reports","/api/admin/users","/api/client/identity"]) {
    const res = await request.get(path);
    expect([401,403],path).toContain(res.status());
  }
});

test("cookie-authenticated browser mutations reject other origins and logout invalidates the signed cookie", async ({ page, context }) => {
  await page.goto("/login");
  await page.locator("#login-email").fill("owner@vorantheus.com");
  await page.locator("#login-password").fill("Owner123!");
  await page.locator("#login-submit-btn").click();
  await page.waitForURL("**/dashboard/owner");
  const origin = new URL(page.url()).origin;
  const session = (await context.cookies()).find(c => c.name === "vorantheus_session");
  expect(session?.httpOnly).toBe(true);
  const denied = await page.request.patch("/api/tenant/settings", { headers: { Origin: "https://other.example.test" }, data: {} });
  expect(denied.status()).toBe(403);
  const absentOrigin = await page.request.patch("/api/tenant/settings", { data: {} });
  expect(absentOrigin.status()).toBe(403);
  const allowed = await page.request.get("/api/auth/me");
  expect((await allowed.json()).authenticated).toBe(true);
  expect(allowed.headers()["cache-control"]).toContain("no-store");
  expect((await page.request.post("/api/auth/logout", { headers: { Origin: origin } })).status()).toBe(200);
  await context.addCookies([session!]);
  const replay = await page.request.get("/api/auth/me");
  expect((await replay.json()).authenticated).toBe(false);
  await page.goto("/dashboard/owner");
  await expect(page).toHaveURL(/\/login$/);
});
