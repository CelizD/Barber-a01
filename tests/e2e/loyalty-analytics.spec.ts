import { expect, test } from "@playwright/test";
import { generateCurrentTotpCode } from "../../src/lib/auth/totp";
import { db } from "../../src/db";
import { users, tenants, saasPlans, auditLogs } from "../../src/db/schema";
import { eq, and, sql } from "drizzle-orm";

test("F06 owner and Staff analytics, audited CSV, plan restrictions and tenant isolation", async ({
  browser,
  request,
}) => {
  test.setTimeout(90000);
  const origin = process.env.APP_URL ?? "http://localhost:3000",
    headers = { Origin: origin };
  const own = "/api/marketing/loyalty/analytics",
    admin = "/api/admin/loyalty";
  const owner = await browser.newContext({ baseURL: origin }),
    staff = await browser.newContext({ baseURL: origin }),
    other = await browser.newContext({ baseURL: origin });
  const [operator] = await db.select().from(users).where(eq(users.email, "admin@vorantheus.com"));
  const [shop] = await db.select().from(tenants).where(eq(tenants.slug, "vorantheus-club"));
  const [starter] = await db.select().from(tenants).where(eq(tenants.slug, "obsidian-cuts"));
  const [plan] = await db.select().from(saasPlans).where(eq(saasPlans.id, shop.planId!));
  try {
    expect((await request.get(own)).status()).toBe(401);
    expect((await request.get(admin)).status()).toBe(401);
    expect(
      (
        await owner.request.post("/api/auth/login", {
          headers,
          data: { email: "owner@vorantheus.com", password: "Owner123!" },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await other.request.post("/api/auth/login", {
          headers,
          data: { email: "f04-other@example.invalid", password: "FixtureF04-owner123!" },
        })
      ).status(),
    ).toBe(200);
    expect((await owner.request.get(admin)).status()).toBe(403);
    expect((await owner.request.get(own + "?tenantId=" + starter.id)).status()).toBe(400);
    expect((await owner.request.get(own + "?days=30&days=90")).status()).toBe(400);
    expect((await other.request.get(own)).status()).toBe(403);
    const ownerPage = await owner.newPage();
    await ownerPage.goto("/dashboard/owner");
    await ownerPage.getByRole("button", { name: "Marketing y Puntos" }).click();
    const ownerPanel = ownerPage
      .locator("section")
      .filter({
        has: ownerPage.getByRole("heading", { name: "Analítica de fidelización", exact: true }),
      })
      .last();
    await expect(ownerPanel.getByText("Ingreso neto POS", { exact: true })).toBeVisible();
    await ownerPanel.getByRole("combobox", { name: "Periodo" }).selectOption("90");
    await expect(ownerPanel.getByRole("link", { name: "Exportar CSV" })).toHaveAttribute(
      "href",
      /days=90/,
    );
    const csv = await owner.request.get(own + "?days=90&format=csv");
    expect(csv.status()).toBe(200);
    expect(csv.headers()["cache-control"]).toContain("no-store");
    expect(csv.headers()["content-type"]).toContain("text/csv");
    expect(await csv.text()).toContain("Compras por cliente");
    expect(await csv.text()).not.toContain("f04-client@example.invalid");

    const login = await staff.request.post("/api/auth/login", {
      headers,
      data: { email: "admin@vorantheus.com", password: "Admin123!" },
    });
    expect((await login.json()).status).toBe("REQUIRES_2FA");
    expect((await staff.request.get(admin)).status()).not.toBe(200);
    expect(
      (
        await staff.request.post("/api/auth/2fa/verify", {
          headers,
          data: { code: generateCurrentTotpCode("JBSWY3DPEHPK3PXP", "admin@vorantheus.com") },
        })
      ).status(),
    ).toBe(200);
    const staffPage = await staff.newPage();
    await staffPage.goto("/dashboard/admin");
    await staffPage.getByRole("button", { name: "Fidelización global", exact: true }).click();
    await expect(staffPage.getByRole("heading", { name: "Fidelización global", exact: true, level: 2 })).toBeVisible();
    const staffPanel = staffPage
      .locator("section")
      .filter({ has: staffPage.getByRole("heading", { name: "Fidelización global", exact: true, level: 2 }) })
      .last();
    await staffPanel.getByRole("button", { name: shop.name, exact: true }).click();
    await expect(staffPanel.getByText("Ingreso neto POS", { exact: true })).toBeVisible();
    const report = await staff.request.get(admin + "?tenantId=" + shop.id);
    expect(report.status()).toBe(200);
    const result = await report.json();
    expect(result.shops.map((s: { id: string }) => s.id)).toEqual([shop.id]);
    expect(result.global).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("f04-client@example.invalid");
    expect(
      (await staff.request.get(admin + "?tenantId=00000000-0000-4000-8000-000000000001")).status(),
    ).toBe(404);
    expect((await staff.request.get(admin + "?page=1&tenantId=" + shop.id)).status()).toBe(400);
    expect((await staff.request.get(admin + "?format=csv&tenantId=" + shop.id)).status()).toBe(200);
    const event = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.actorUserId, operator.id),
          eq(auditLogs.tenantId, shop.id),
          eq(auditLogs.action, "STAFF_LOYALTY_EXPORTED"),
        ),
      );
    expect(event.length).toBeGreaterThan(0);
    const toggle = { planId: plan.id, key: "loyalty_analytics", enabled: false };
    expect(
      (
        await staff.request.patch("/api/admin/feature-flags", {
          headers: { Origin: "https://foreign.example.invalid" },
          data: toggle,
        })
      ).status(),
    ).toBe(403);
    expect(
      (await staff.request.patch("/api/admin/feature-flags", { headers, data: toggle })).status(),
    ).toBe(200);
    expect((await owner.request.get(own + "?format=csv")).status()).toBe(403);
    expect((await owner.request.get(own)).status()).toBe(403);
    expect((await staff.request.get(admin + "?tenantId=" + shop.id)).status()).toBe(200);
    expect(
      (
        await staff.request.patch("/api/admin/feature-flags", {
          headers,
          data: { ...toggle, enabled: true },
        })
      ).status(),
    ).toBe(200);
    expect((await owner.request.get(own)).status()).toBe(200);
    await db.update(users).set({ staffRole: "AUDITOR" }).where(eq(users.id, operator.id));
    expect((await staff.request.get(admin)).status()).toBe(200);
    expect(
      (await staff.request.patch("/api/admin/feature-flags", { headers, data: toggle })).status(),
    ).toBe(403);
    await db.update(users).set({ staffRole: "SUPPORT" }).where(eq(users.id, operator.id));
    expect((await staff.request.get(admin + "?format=csv")).status()).toBe(403);
  } finally {
    await db.update(users).set({ staffRole: operator.staffRole }).where(eq(users.id, operator.id));
    await db
      .update(saasPlans)
      .set({ featureFlagsJson: sql`${JSON.stringify(plan.featureFlagsJson)}::jsonb` })
      .where(eq(saasPlans.id, plan.id));
    await Promise.all([owner.close(), staff.close(), other.close()]);
  }
});
