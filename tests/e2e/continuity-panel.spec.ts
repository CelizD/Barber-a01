import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../../src/db";
import { generateCurrentTotpCode } from "../../src/lib/auth/totp";

test("continuity panel requires Staff MFA and exposes only aggregate signals",async({browser,request})=>{
  const origin=process.env.APP_URL ?? "http://localhost:3000";
  const path="/api/admin/observability";
  expect((await request.get(path)).status()).toBe(401);
  const owner=await browser.newContext({baseURL:origin});
  const staff=await browser.newContext({baseURL:origin});
  try {
    expect((await owner.request.post("/api/auth/login",{headers:{Origin:origin},data:{email:"owner@vorantheus.com",password:"Owner123!"}})).status()).toBe(200);
    expect((await owner.request.get(path)).status()).toBe(403);
    const login=await staff.request.post("/api/auth/login",{headers:{Origin:origin},data:{email:"admin@vorantheus.com",password:"Admin123!"}});
    expect((await login.json()).status).toBe("REQUIRES_2FA");
    expect((await staff.request.get(path)).status()).not.toBe(200);
    expect((await staff.request.post("/api/auth/2fa/verify",{headers:{Origin:origin},data:{code:generateCurrentTotpCode("JBSWY3DPEHPK3PXP","admin@vorantheus.com")}})).status()).toBe(200);
    const page=await staff.newPage();
    const errors:string[]=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto("/dashboard/admin");
    await page.getByRole("button",{name:"Monitoreo y Churn",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Continuidad operativa"})).toBeVisible();
    await expect(page.getByText("Estado:",{exact:false}).first()).toBeVisible();
    const res=await staff.request.get(path);
    expect(res.status()).toBe(200);
    expect(res.headers()["cache-control"]).toBe("private, no-store");
    const {continuity}=await res.json();
    expect(["OK","REVIEW","WARNING","CRITICAL"]).toContain(continuity.status);
    expect(Array.isArray(continuity.signals)).toBe(true);
    await expect(page.getByRole("heading",{name:"Google Wallet · cola local"})).toBeVisible();
    expect(continuity.evidence.googleWallet).toEqual({
      due:expect.any(Number),overdue:expect.any(Number),failed:expect.any(Number),
      expiredLeases:expect.any(Number),revocationsPending:expect.any(Number),
      revocationsFailed:expect.any(Number),restoreQuarantined:expect.any(Number),revocationsOverdue:expect.any(Number),revocationsAgeUnknown:expect.any(Number),uncertainWrites:expect.any(Number),providerAvailability:"UNKNOWN"
    });
    await expect(page.getByRole("heading",{name:"Google Wallet · protección local"})).toBeVisible();
    expect(continuity.evidence.googleWalletGuard).toEqual({
      issued:expect.any(String),denied:expect.any(String),circuitsOpenOrProbing:expect.any(Number),
      saturatedIssuers:expect.any(Number),limitedTenants:expect.any(Number),activeSlots:expect.any(Number),trips:expect.any(String)
    });
    for(const s of continuity.signals) expect(Object.keys(s).every(k=>["code","severity","count","job"].includes(k))).toBe(true);
    // Wallet consumption throttling must not inflate access lockout counts.
    const baseline=(await (await staff.request.get(path)).json()).metrics.activeLockoutsCount;
    const walletKey="wallet-issue:v1:"+randomUUID();
    const loginKey="login-account:v2:"+randomUUID();
    try {
      await db.execute(sql`INSERT INTO public.auth_login_attempts(identifier,failed_count,window_started_at,locked_until,updated_at)
        VALUES (${walletKey},12,now(),now()+interval '15 minutes',now()),
          (${loginKey},8,now(),now()+interval '15 minutes',now())`);
      const snapshot=await (await staff.request.get(path)).json();
      expect(snapshot.metrics.activeLockoutsCount).toBe(baseline+1);
      expect(JSON.stringify(snapshot)).not.toContain(walletKey);
    } finally {
      await db.execute(sql`DELETE FROM public.auth_login_attempts WHERE identifier IN (${walletKey},${loginKey})`);
    }
    expect(errors).toEqual([]);
  } finally {await owner.close();await staff.close();}
});
