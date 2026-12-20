import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import QRCode from "qrcode";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { buildTotpUri, generateTotpSecret, verifyTotpCode } from "@/lib/auth/totp";
import { recordAuditLog } from "@/lib/audit";

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("rotate") }),
  z.object({ action: z.literal("verify_test"), code: z.string().min(6).max(8) }),
]);

export async function GET() {
  const auth = await requireRole(["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.id, auth.session.sub))
    .limit(1);

  if (!user) {
    return NextResponse.json({ error: "Usuario no encontrado" }, { status: 404 });
  }

  let secret = user.totpSecret;
  if (!secret) {
    secret = generateTotpSecret();
    await db
      .update(users)
      .set({ totpSecret: secret, totpEnabled: true, updatedAt: new Date() })
      .where(eq(users.id, user.id));
  }

  const otpauthUri = buildTotpUri(secret, user.email);
  const qrDataUrl = await QRCode.toDataURL(otpauthUri, {
    margin: 1,
    width: 220,
    color: { dark: "#09090b", light: "#f4f1ea" },
  });

  return NextResponse.json({
    email: user.email,
    totpEnabled: user.totpEnabled,
    secret,
    otpauthUri,
    qrDataUrl,
  });
}

export async function POST(request: Request) {
  const auth = await requireRole(["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Acción 2FA inválida" }, { status: 400 });
  }

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.id, auth.session.sub))
    .limit(1);

  if (!user) {
    return NextResponse.json({ error: "Usuario no encontrado" }, { status: 404 });
  }

  if (parsed.data.action === "verify_test") {
    const valid = user.totpSecret
      ? verifyTotpCode(user.totpSecret, user.email, parsed.data.code)
      : false;
    return NextResponse.json({ valid });
  }

  const newSecret = generateTotpSecret();
  await db
    .update(users)
    .set({ totpSecret: newSecret, totpEnabled: true, updatedAt: new Date() })
    .where(eq(users.id, user.id));

  await recordAuditLog({
    actorUserId: user.id,
    action: "ADMIN_2FA_SECRET_ROTATED",
    entityType: "user",
    entityId: user.id,
  });

  const otpauthUri = buildTotpUri(newSecret, user.email);
  const qrDataUrl = await QRCode.toDataURL(otpauthUri, {
    margin: 1,
    width: 220,
    color: { dark: "#09090b", light: "#f4f1ea" },
  });

  return NextResponse.json({
    email: user.email,
    totpEnabled: true,
    secret: newSecret,
    otpauthUri,
    qrDataUrl,
  });
}
