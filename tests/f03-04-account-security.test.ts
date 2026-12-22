import { randomUUID, randomBytes } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, tenants, users, userSessions } from "@/db/schema";
import { hashPassword } from "@/lib/auth/password";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { POST as password } from "@/app/api/auth/password/route";
import { GET as list } from "@/app/api/auth/sessions/route";
import { GET as activity, DELETE as forget } from "@/app/api/auth/security/route";
import { getSession } from "@/lib/auth/session";
import { buildLoginRateLimitKey, loginAccountKey } from "@/lib/auth/rate-limit";
import { DEVICE_COOKIE, SESSION_PROOF_COOKIE, hashSessionProof, matchesSessionProof } from "@/lib/auth/session-protection";
import { verifySessionToken } from "@/lib/auth/jwt";
import { POST as verifyMfa } from "@/app/api/auth/2fa/verify/route";
import { generateTotpSecret, generateCurrentTotpCode } from "@/lib/auth/totp";
import { sealTotpSecret } from "@/lib/auth/totp-storage";

const jar = vi.hoisted(() => ({ session: "", proof: "", challenge: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name:string) => {
  const value = name === "vorantheus_session" ? jar.session : name === "vorantheus_session_proof" ? jar.proof : name === "vorantheus_2fa_challenge" ? jar.challenge : "";
  return value ? { value } : undefined;
} }) }));
const pass = "Local-QA-2026!Secure";
const ids: string[] = [], tenantIds: string[] = [];
async function account() {
  const [tenant] = await db.insert(tenants).values({ name: "Security QA", slug: "f0304-"+randomUUID() }).returning();
  tenantIds.push(tenant.id);
  const [u] = await db.insert(users).values({ email: randomUUID()+"@example.invalid", fullName: "QA", role: "OWNER", tenantId: tenant.id, passwordHash: hashPassword(pass) }).returning();
  ids.push(u.id); return u;
}
const req = (body: object, method = "POST", device?: string, ip = "192.0.2.10") => new Request("https://example.invalid/api", {method, headers: {
  "Content-Type":"application/json", Origin:"https://example.invalid", "x-forwarded-for":ip,
  ...(device ? { Cookie: DEVICE_COOKIE+"="+device } : {}),
},body: JSON.stringify(body)});
async function auth(u: typeof users.$inferSelect, device?: string) {
  const response = await login(req({email:u.email,password:pass},"POST",device));
  expect(response.status).toBe(200);
  const token = response.cookies.get("vorantheus_session")!.value;
  const proof = response.cookies.get(SESSION_PROOF_COOKIE)!.value;
  const marker = response.cookies.get(DEVICE_COOKIE)!.value;
  return {token, proof, marker, response};
}
const use = (a: {token:string; proof:string}) => { jar.session=a.token; jar.proof=a.proof; };
const events = async () => (await (await activity()).json()).events as {action:string}[];
afterEach(()=>{jar.session="";jar.proof="";jar.challenge="";vi.unstubAllEnvs();});
afterAll(async()=>{ if(ids.length) { await db.delete(auditLogs).where(inArray(auditLogs.actorUserId,ids)); await db.delete(users).where(inArray(users.id,ids)); } if(tenantIds.length) await db.delete(tenants).where(inArray(tenants.id,tenantIds)); });

describe("F03.04 device proof, recognition, security alerts and throttling",()=>{
  it("rejects a current stolen JWT without the independent proof, deduplicates alerts and cannot remotely log out its owner",async()=>{
    const u=await account(), a=await auth(u);
    expect(a.response.cookies.get(SESSION_PROOF_COOKIE)?.httpOnly).toBe(true);
    expect(a.response.cookies.get(DEVICE_COOKIE)?.httpOnly).toBe(true);
    use(a); expect((await getSession())?.sub).toBe(u.id);
    const [{proofHash,deviceHash}]=await db.select().from(userSessions).where(eq(userSessions.userId,u.id));
    expect(proofHash).toBe(hashSessionProof(a.proof)); expect(deviceHash).not.toBe(a.marker);
    jar.proof="";
    expect(await Promise.all(Array.from({length:8},()=>getSession()))).toEqual(Array(8).fill(null));
    expect((await logout()).status).toBe(200);
    jar.proof=randomBytes(32).toString("hex"); expect(await getSession()).toBeNull();
    use(a); expect(await getSession()).toBeTruthy();
    expect((await events()).filter(e=>e.action==="AUTH_PROOF_REJECTED")).toHaveLength(1);
    const data=JSON.stringify(await (await list()).json())+JSON.stringify(await events());
    for(const secret of [a.token,a.proof,a.marker,proofHash,deviceHash]) expect(data).not.toContain(secret!);
  });
  it("recognizes a previous browser only after full authentication, prevents fixation and clears its lineage on request",async()=>{
    const u=await account(), injected=randomBytes(32).toString("hex");
    const a=await auth(u,injected);
    expect(a.marker).not.toBe(injected);
    const b=await auth(u,a.marker);
    expect(b.marker).toBe(a.marker); expect(b.proof).not.toBe(a.proof);
    use(b); expect(await getSession()).toBeTruthy();
    expect((await events()).some(e=>e.action==="AUTH_DEVICE_RECOGNIZED")).toBe(true);
    const history=(await (await list()).json()).sessions;
    const current=history.find((s:{current:boolean})=>s.current);
    expect(current.recognized).toBe(true);
    expect((await forget(req({id:current.id},"DELETE"))).status).toBe(200);
    expect(await getSession()).toBeTruthy();
    const c=await auth(u,b.marker); expect(c.marker).not.toBe(b.marker);
    use(c); expect((await events()).some(e=>e.action==="AUTH_DEVICE_FORGOTTEN")).toBe(true);
    const [row]=await db.select().from(userSessions).where(and(eq(userSessions.userId,u.id),eq(userSessions.jti,(await verifySessionToken(c.token))!.jti!)));
    expect(row.deviceRecognized).toBe(false);
  });
  it("scopes device markers, event history and forget requests to the authenticated account",async()=>{
    const a=await account(), b=await account(), one=await auth(a), two=await auth(b,one.marker);
    expect(two.marker).not.toBe(one.marker);
    use(two);
    const [foreign]=await db.select().from(userSessions).where(eq(userSessions.userId,a.id));
    expect((await forget(req({id:foreign.id},"DELETE"))).status).toBe(404);
    expect((await forget(req({id:"invalid"},"DELETE"))).status).toBe(400);
    expect((await events()).filter(e=>e.action==="AUTH_DEVICE_NEW")).toHaveLength(1);
    expect(JSON.stringify(await (await list()).json())).not.toContain(foreign.id);
    jar.proof=""; expect((await activity()).status).toBe(401);
  });
  it("rotates both session proof and recognized browser on credential change",async()=>{
    const u=await account(), a=await auth(u); use(a);
    const result=await password(req({currentPassword:pass,newPassword:"Local-QA-New-2026!Strong"},"POST",a.marker));
    expect(result.status).toBe(200);
    const replacement={token:result.cookies.get("vorantheus_session")!.value,proof:result.cookies.get(SESSION_PROOF_COOKIE)!.value};
    expect(replacement.proof).not.toBe(a.proof); expect(result.cookies.get(DEVICE_COOKIE)?.value).not.toBe(a.marker);
    use({...replacement,proof:a.proof}); expect(await getSession()).toBeNull();
    use(replacement); expect(await getSession()).toBeTruthy();
    use(a); expect(await getSession()).toBeNull();
  });
  it("limits account attempts across IP rotation without evicting a valid session and emits one alert",async()=>{
    const u=await account(), a=await auth(u);
    for(let i=0;i<12;i++) {
      const response=await login(req({email:u.email,password:"Incorrect-Password"},"POST",undefined,"198.51.100."+(i+1)));
      expect(response.status).toBe(i<8?401:429);
      if(i>=8) expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
    }
    use(a); expect(await getSession()).toBeTruthy();
    expect((await events()).filter(e=>e.action==="AUTH_LOGIN_THROTTLED")).toHaveLength(1);
  });
  it("never bypasses Staff MFA on a recognized browser and throttles repeated invalid MFA attempts",async()=>{
    const id=randomUUID(), secret=generateTotpSecret();
    const [u]=await db.insert(users).values({id,email:randomUUID()+"@example.invalid",fullName:"Staff QA",role:"SUPER_ADMIN",
      staffRole:"SUPPORT",passwordHash:hashPassword(pass),totpEnabled:true,totpSecret:sealTotpSecret(secret,id)}).returning();
    ids.push(id);
    const challenge=await login(req({email:u.email,password:pass}));
    expect((await challenge.json()).status).toBe("REQUIRES_2FA");
    expect(challenge.cookies.get(SESSION_PROOF_COOKIE)).toBeUndefined();
    jar.challenge=challenge.cookies.get("vorantheus_2fa_challenge")!.value;
    const result=await verifyMfa(req({code:generateCurrentTotpCode(secret,u.email)}));
    expect(result.status).toBe(200);
    use({token:result.cookies.get("vorantheus_session")!.value,proof:result.cookies.get(SESSION_PROOF_COOKIE)!.value});
    const marker=result.cookies.get(DEVICE_COOKIE)!.value;
    const again=await login(req({email:u.email,password:pass},"POST",marker));
    expect((await again.json()).status).toBe("REQUIRES_2FA");
    expect(again.cookies.get("vorantheus_session")).toBeUndefined();
    jar.challenge=again.cookies.get("vorantheus_2fa_challenge")!.value;
    for(let i=0;i<10;i++) expect((await verifyMfa(req({code:"invalid-code"},"POST",marker))).status).toBe(i<8?401:429);
    expect(await getSession()).toBeTruthy();
    expect((await events()).filter(e=>e.action==="AUTH_MFA_THROTTLED")).toHaveLength(1);
  });
  it("hashes full normalized keys, validates IP syntax, and fails closed for missing proof outside the test environment",()=>{
    const prefix="a".repeat(220);
    expect(loginAccountKey(prefix+"x@example.invalid")).not.toBe(loginAccountKey(prefix+"y@example.invalid"));
    expect(loginAccountKey("USER@EXAMPLE.INVALID")).toBe(loginAccountKey("user@example.invalid"));
    expect(loginAccountKey("user@example.invalid")).not.toContain("user@");
    expect(buildLoginRateLimitKey(req({},"POST",undefined,"malformed"),"a@b.com")).toBe(buildLoginRateLimitKey(req({},"POST",undefined,"another-invalid"),"a@b.com"));
    const proof=randomBytes(32).toString("hex");
    expect(matchesSessionProof(hashSessionProof(proof),proof)).toBe(true);
    expect(matchesSessionProof(hashSessionProof(proof),"not-hex")).toBe(false);
    vi.stubEnv("NODE_ENV","production"); expect(matchesSessionProof(null,proof)).toBe(false);
  });
});
