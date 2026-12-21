/** Offline browser smoke: only a fresh local Next server, no real DB. */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { chromium } from "@playwright/test";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

async function main() {
  if (
    process.env.DATABASE_URL !==
    "postgresql://nobody:nobody@127.0.0.1:1/barber_release_test_offline"
  )
    throw new Error("OFFLINE_DATABASE_REQUIRED");
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  if (!address || typeof address === "string") throw new Error("NO_LOCAL_PORT");
  const port = address.port;
  await new Promise<void>((r, j) => socket.close((e) => (e ? j(e) : r())));
  const origin = "http://127.0.0.1:" + port;
  const child = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)],
    {
      env: { ...process.env, APP_URL: origin, SAAS_APP_HOST: "127.0.0.1", NODE_ENV: "production" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout.resume();
  child.stderr.resume();
  try {
    let health: Response | undefined;
    for (let n = 0; n < 50; n++) {
      if (child.exitCode !== null) throw new Error("LOCAL_SERVER_EXITED");
      try {
        health = await fetch(origin + "/api/health", { signal: AbortSignal.timeout(2000) });
        break;
      } catch {
        await delay(300);
      }
    }
    if (health?.status !== 503 || (await health.json()).db !== "disconnected")
      throw new Error("EXPECTED_FAIL_CLOSED_HEALTH");
    if (process.argv.includes("--http-only")) {
      const home = await fetch(origin + "/");
      const html = await home.text();
      if (
        home.status !== 200 ||
        !html.includes("Precisión absoluta") ||
        !html.includes("Contratación temporalmente no disponible") ||
        html.includes('href="/registro"')
      )
        throw new Error("LANDING_HTTP_FAILED");
      const signup = await fetch(origin + "/registro");
      if (
        signup.status !== 200 ||
        !(await signup.text()).includes("Contratación temporalmente no disponible")
      )
        throw new Error("SIGNUP_FAIL_CLOSED_HTTP_FAILED");
      const rejected = await fetch(origin + "/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", origin: "https://foreign.example.invalid" },
        body: "{}",
      });
      if (rejected.status !== 403) throw new Error("CROSS_ORIGIN_LOGIN_NOT_BLOCKED");
      const login = await fetch(origin + "/login");
      if (login.status !== 200 || !(await login.text()).includes("login-email"))
        throw new Error("LOGIN_HTTP_FAILED");
      console.log(
        "HTTP smoke passed: landing 200, signup disabled, login 200, cross-origin 403, health 503 without database.",
      );
      return;
    }
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    });
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const home = await page.goto(origin + "/", { waitUntil: "networkidle" });
      if (
        home?.status() !== 200 ||
        !(await page.getByRole("heading", { level: 1 }).textContent())?.includes(
          "Precisión absoluta",
        )
      )
        throw new Error("LANDING_FAILED");
      const desktop = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      await page.setViewportSize({ width: 390, height: 844 });
      const mobile = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      const login = await page.goto(origin + "/login", { waitUntil: "networkidle" });
      if (
        login?.status() !== 200 ||
        !(await page.locator("#login-email").isVisible()) ||
        !(await page.locator("#login-submit-btn").isVisible())
      )
        throw new Error("LOGIN_PAGE_FAILED");
      if (errors.length) throw new Error("BROWSER_RUNTIME_ERRORS: " + errors.length);
      console.log(
        "Browser smoke passed: landing desktop/mobile, login rendering, health 503 without database; overflow:",
        { desktop: !desktop, mobile: !mobile },
      );
      if (!desktop || !mobile) throw new Error("LANDING_HORIZONTAL_OVERFLOW");
    } finally {
      await browser.close();
    }
  } finally {
    child.kill();
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : "BROWSER_SMOKE_FAILED");
  process.exitCode = 1;
});
