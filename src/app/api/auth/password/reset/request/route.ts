import { after, NextResponse } from "next/server";
import { z } from "zod";
import { passwordResetAvailable, sendPasswordReset } from "@/lib/auth/password-reset";
import { limitPublicMutation } from "@/lib/security/public-rate-limit";

const schema = z.object({ email: z.string().trim().email().max(254) }).strict();
const reply = (body: object, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

// Not wrapped in observeRoute: its label allowlist is a database constraint (0064).
export async function POST(request: Request) {
  try {
    const limited = await limitPublicMutation(request, "password-reset", 10);
    if (limited) return limited;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return reply({ error: "Escribe un correo válido." }, 400);
    if (!passwordResetAvailable())
      return reply({ error: "La recuperación por correo no está disponible por ahora. Contacta a soporte." }, 503);
    // After the response, so its timing does not reveal whether the account exists.
    after(() => sendPasswordReset(parsed.data.email));
    return reply({ ok: true });
  } catch {
    return reply({ error: "No se pudo procesar la solicitud." }, 500);
  }
}
