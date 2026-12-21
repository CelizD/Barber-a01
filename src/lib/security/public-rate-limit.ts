import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { reserveAuthAttempt } from "@/lib/auth/rate-limit";

// Abuse throttling, not identity proof. The deployment edge must sanitize
// forwarded client IP headers; all unknown IPs share a conservative bucket.
export async function limitPublicMutation(request: Request, action: string, max = 30): Promise<NextResponse | null> {
  const ip = (request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() || "unknown").slice(0, 64);
  const digest = createHash("sha256").update(ip).digest("hex");
  if (await reserveAuthAttempt("public:" + action + ":" + digest, max)) return null;
  return NextResponse.json({ error: "Demasiadas solicitudes; intenta más tarde" }, { status: 429 });
}
