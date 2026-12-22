import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { db } from "../../src/db";
import { auditLogs, users } from "../../src/db/schema";
import { eq } from "drizzle-orm";

test("notification delivered after offline period, read survives reload, mobile dialog accessible",async({browser})=>{
  const origin=process.env.APP_URL??"http://localhost:3000";
  if(!["127.0.0.1","localhost"].includes(new URL(process.env.DATABASE_URL!).hostname))throw Error("Local DB required");
  const ctx=await browser.newContext({baseURL:origin,viewport:{width:375,height:812}});
  const id=randomUUID();
  try{
    expect((await ctx.request.post("/api/auth/login",{headers:{Origin:origin},data:{email:"owner@vorantheus.com",password:"Owner123!"}})).status()).toBe(200);
    const [owner]=await db.select().from(users).where(eq(users.email,"owner@vorantheus.com"));
    const page=await ctx.newPage();
    await page.goto("/dashboard/owner");
    await page.getByRole("button",{name:"Notificaciones",exact:true}).click();
    const dialog=page.getByRole("dialog",{name:"Notificaciones"});
    await expect(dialog.getByRole("status")).toContainText("sin leer");
    await ctx.setOffline(true);
    await expect(dialog.getByRole("status")).toContainText("reconectando");
    await db.insert(auditLogs).values({id,actorUserId:owner.id,tenantId:owner.tenantId,entityType:"user",entityId:owner.id,action:"AUTH_PASSWORD_CHANGED"});
    await ctx.setOffline(false);
    await expect(dialog.getByText("Contraseña actualizada",{exact:true}).first()).toBeVisible({timeout:20000});
    await dialog.getByRole("button",{name:"Marcar avisos visibles como leídos"}).click();
    await expect(dialog.getByText("Contraseña actualizada",{exact:true}).first().locator("..")).toContainText("Leído");
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await page.reload();
    await page.getByRole("button",{name:"Notificaciones",exact:true}).click();
    await expect(dialog.getByText("Contraseña actualizada",{exact:true}).first().locator("..")).toContainText("Leído");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }finally{await ctx.close();await db.delete(auditLogs).where(eq(auditLogs.id,id));}
});
