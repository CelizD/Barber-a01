import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createStaffGateToken,
  isStaffGateEnabled,
  STAFF_GATE_COOKIE,
  verifyStaffGateCredentials,
} from "@/lib/security/staff-gate";

const gateSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export async function POST(request: Request) {
  try {
    if (!isStaffGateEnabled()) {
      return NextResponse.json({ ok: true, gateEnabled: false });
    }

    const body = await request.json();
    const parsed = gateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ingresa tu usuario y contraseña de acceso Staff." },
        { status: 400 },
      );
    }

    const valid = verifyStaffGateCredentials(parsed.data.username, parsed.data.password);
    if (!valid) {
      return NextResponse.json(
        { error: "Usuario o contraseña de acceso Staff incorrectos." },
        { status: 401 },
      );
    }

    const token = await createStaffGateToken();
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
  } catch {
    return NextResponse.json(
      { error: "No fue posible verificar las credenciales de acceso." },
      { status: 500 },
    );
  }
}
