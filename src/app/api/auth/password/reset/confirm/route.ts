import { NextResponse } from "next/server";
import { z } from "zod";
import { resetPassword } from "@/lib/auth/password-reset";
import { buildLoginRateLimitKey, clearLoginFailures } from "@/lib/auth/rate-limit";
import { validateStrongPassword } from "@/lib/security/password-policy";
import { limitPublicMutation } from "@/lib/security/public-rate-limit";

const schema = z.object({ token: z.string().min(1).max(256), newPassword: z.string().max(128) }).strict();
const reply = (body: object, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  try {
    const limited = await limitPublicMutation(request, "password-reset-confirm", 20);
    if (limited) return limited;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return reply({ error: "Solicitud inválida." }, 400);
    const policy = validateStrongPassword(parsed.data.newPassword);
    if (!policy.valid) return reply({ error: policy.errors.join(" ") }, 400);
    const result = await resetPassword(parsed.data.token, parsed.data.newPassword);
    if (!result) return reply({ error: "El enlace no es válido, ya se usó o caducó. Solicita uno nuevo." }, 400);
    await clearLoginFailures(buildLoginRateLimitKey(request, result.email));
    return reply({ ok: true });
  } catch {
    return reply({ error: "No se pudo cambiar la contraseña." }, 500);
  }
}
