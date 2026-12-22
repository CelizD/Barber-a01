import { readBoundedText, RequestBodyError } from "@/lib/security/bounded-body";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createStaffGateToken,
  isStaffGateEnabled,
  getStaffGateConfig,
  STAFF_GATE_COOKIE,
  verifyStaffGateCredentials,
} from "@/lib/security/staff-gate";

import { reserveAuthAttempt, clearLoginFailures } from "@/lib/auth/rate-limit";

const gateSchema = z.object({
  username: z.string().min(1).max(256),
  password: z.string().min(1).max(256),
});

export async function POST(request: Request) {
  try {
    if (!isStaffGateEnabled()) {
      return NextResponse.json({ ok: true, gateEnabled: false });
    }

    if (!getStaffGateConfig()) {
      return NextResponse.json({ error: "Acceso Staff temporalmente no disponible" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    const body: unknown = JSON.parse(await readBoundedText(request, 8192));
    const parsed = gateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ingresa tu usuario y contraseña de acceso Staff." },
        { status: 400 },
      );
    }

    const rateKey = "staff-gate:global";
    if (!(await reserveAuthAttempt(rateKey))) return NextResponse.json({ error: "Demasiados intentos de acceso" }, { status: 429 });
    const valid = verifyStaffGateCredentials(parsed.data.username, parsed.data.password);
    if (!valid) {
      return NextResponse.json(
        { error: "Usuario o contraseña de acceso Staff incorrectos." },
        { status: 401 },
      );
    }

    await clearLoginFailures(rateKey);
    const token = await createStaffGateToken();
    if (!token) return NextResponse.json({ error: "Acceso Staff temporalmente no disponible" }, { status: 503 });
    const res = NextResponse.json({ ok: true });
    if (token) {
      const isHttps =
        request.headers.get("x-forwarded-proto") === "https" ||
        process.env.COOKIE_SECURE === "true" ||
        process.env.NODE_ENV === "production";

      res.cookies.set(STAFF_GATE_COOKIE, token, {
        httpOnly: true,
        sameSite: "lax",
        secure: isHttps,
        path: "/",
        maxAge: 60 * 60 * 24,
      });
    }
    return res;
  } catch (error) {
    if (error instanceof RequestBodyError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "Solicitud inválida" }, { status: 400 });
    return NextResponse.json(
      { error: "No fue posible verificar las credenciales de acceso." },
      { status: 500 },
    );
  }
}
