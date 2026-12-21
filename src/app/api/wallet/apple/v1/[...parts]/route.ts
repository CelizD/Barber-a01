import { NextResponse } from "next/server";
import {
  appleAuthorized,
  appleConfig,
  appleUpdatesEnabled,
  listApplePasses,
  registerAppleDevice,
  unregisterAppleDevice,
  updatedApplePass,
  validDevice,
  validPushToken,
} from "@/modules/loyalty/apple-wallet";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ parts: string[] }> };
const headers = { "Cache-Control": "no-store" };
const empty = (status: number) => new NextResponse(null, { status, headers });
async function handle(req: Request, ctx: Context) {
  if (!appleUpdatesEnabled()) return empty(503);
  const c = appleConfig(),
    p = (await ctx.params).parts;
  try {
    if (
      p[0] === "devices" &&
      p[2] === "registrations" &&
      validDevice(p[1] ?? "") &&
      p[3] === c.passType
    ) {
      if (p.length === 4 && req.method === "GET") {
        const since = new URL(req.url).searchParams.get("passesUpdatedSince") ?? "0";
        const list = await listApplePasses(c, p[1], since);
        return list ? NextResponse.json(list, { headers }) : empty(204);
      }
      if (p.length === 5 && ["POST", "DELETE"].includes(req.method)) {
        if (!appleAuthorized(c, p[3], p[4], req.headers.get("authorization"))) return empty(401);
        if (req.method === "DELETE") {
          await unregisterAppleDevice(c, p[4], p[1]);
          return empty(200);
        }
        // Apple sends a small JSON object. Bound the input and reject non-hex tokens.
        const length = Number(req.headers.get("content-length") ?? 0);
        if (length > 2048) return empty(413);
        const reader = req.body?.getReader();
        if (!reader) return empty(400);
        const chunks: Uint8Array[] = [];
        let size = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 2048) {
            await reader.cancel();
            return empty(413);
          }
          chunks.push(value);
        }
        const token = JSON.parse(Buffer.concat(chunks).toString("utf8"))?.pushToken;
        if (typeof token !== "string" || !validPushToken(token)) return empty(400);
        return empty(await registerAppleDevice(c, p[4], p[1], token));
      }
    }
    if (p[0] === "passes" && p.length === 3 && req.method === "GET") {
      if (!appleAuthorized(c, p[1], p[2], req.headers.get("authorization"))) return empty(401);
      const pass = await updatedApplePass(c, p[2]);
      return pass
        ? new NextResponse(new Uint8Array(pass), {
            headers: { ...headers, "Content-Type": "application/vnd.apple.pkpass" },
          })
        : empty(401);
    }
    // Apple diagnostic messages are intentionally discarded, never stored or logged.
    if (p.length === 1 && p[0] === "log" && req.method === "POST") return empty(200);
    return empty(404);
  } catch (e) {
    return empty(e instanceof SyntaxError ? 400 : 503);
  }
}
export const GET = handle;
export const POST = handle;
export const DELETE = handle;
