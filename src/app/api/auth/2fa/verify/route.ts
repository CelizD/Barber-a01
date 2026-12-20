import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import {
  attachSessionCookie,
  CHALLENGE_COOKIE_NAME,
  getTwoFactorChallenge,
} from "@/lib/auth/session";
import { verifyTotpCode } from "@/lib/auth/totp";
import { signSessionToken } from "@/lib/auth/jwt";
import { recordAuditLog } from "@/lib/audit";

const verifySchema = z.object({
  code: z.string().min(6).max(8),
});

export async function POST(request: Request) {
  try {
    const challenge = await getTwoFactorChallenge();
    if (!challenge) {
      return NextResponse.json(
        { error: "Desafío 2FA expirado. Inicia sesión nuevamente." },
        { status: 401 },
      );
    }

    const body = await request.json();
    const parsed = verifySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Código 2FA inválido" }, { status: 400 });
    }

    const [user] = await db.select().from(users).where(eq(users.id, challenge.sub)).limit(1);
    if (!user || !user.totpSecret || !user.isActive) {
      return NextResponse.json({ error: "Usuario no válido para 2FA" }, { status: 401 });
    }

    const valid = verifyTotpCode(user.totpSecret, user.email, parsed.data.code);
    if (!valid) {
      return NextResponse.json({ error: "Código TOTP incorrecto" }, { status: 401 });
    }

    const token = await signSessionToken({
      sub: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      tenantId: user.tenantId,
      twoFactorVerified: true,
    });

    await recordAuditLog({
      actorUserId: user.id,
      action: "AUTH_2FA_VERIFIED",
      entityType: "user",
      entityId: user.id,
      metadata: { role: user.role },
    });

    const res = NextResponse.json({
      status: "AUTHENTICATED",
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        tenantId: user.tenantId,
      },
    });
    attachSessionCookie(res, token);
    res.cookies.set(CHALLENGE_COOKIE_NAME, "", { httpOnly: true, path: "/", maxAge: 0 });
    return res;
  } catch (err) {
    console.error("[auth/2fa/verify] error:", err);
    return NextResponse.json({ error: "Error verificando 2FA" }, { status: 500 });
  }
}
