import { observeRoute } from "@/lib/observability/route";
import { createSessionProtection } from "@/lib/auth/session-protection";
import { NextResponse } from "next/server";
import { limitPublicMutation } from "@/lib/security/public-rate-limit";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { hashPassword } from "@/lib/auth/password";
import { signSessionToken, verifySessionToken } from "@/lib/auth/jwt";
import { attachSessionCookie, recordUserSession } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit";
import { createClientNotification } from "@/modules/client-portal/service";

const signupSchema = z.object({
  fullName: z.string().min(2).max(140),
  email: z.string().email(),
  phone: z.string().min(8).max(32).optional().or(z.literal("")),
  password: z.string().min(10).max(120),
});

async function handlePOST(request: Request) {
  try {
    const limited = await limitPublicMutation(request, "client-signup", 15);
    if (limited) return limited;
    const body = await request.json();
    const parsed = signupSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Completa tu nombre, correo válido y una contraseña de al menos 10 caracteres." },
        { status: 400 },
      );
    }

    const email = parsed.data.email.trim().toLowerCase();
    const fullName = parsed.data.fullName.trim();

    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (existing) {
      return NextResponse.json(
        { error: "Ya existe una cuenta registrada con ese correo. Inicia sesión en la otra pestaña." },
        { status: 409 },
      );
    }

    const [created] = await db
      .insert(users)
      .values({
        tenantId: null,
        email,
        passwordHash: hashPassword(parsed.data.password),
        fullName,
        phone: parsed.data.phone?.trim() || null,
        role: "CLIENT",
        isActive: true,
      })
      .returning();

    // Contact information provided at sign-up is not proof of ownership of existing CRM history.
    // Historical linking must use a separately verified claim flow.
    await createClientNotification({
      userId: created.id,
      title: "¡Bienvenido a Vorantheus Clientes!",
      body: "Sigue a tus barberías favoritas en el Marketplace para recibir ofertas, promociones y acceder a tus folios QR y reseñas.",
      category: "SYSTEM",
      actionUrl: "/marketplace",
    }).catch(() => {});

    const protection = createSessionProtection(request);
    const token = await signSessionToken({
      sub: created.id,
      email: created.email,
      fullName: created.fullName,
      role: "CLIENT",
      tenantId: null,
      twoFactorVerified: true,
    });

    const decoded = await verifySessionToken(token);
    if (!decoded?.jti || !decoded.exp) throw new Error("Invalid session");
    {
      await recordUserSession({ protection,
        jti: decoded.jti,
        userId: created.id,
        request,
        exp: decoded.exp,
        expected: created,
      });
    }

    await recordAuditLog({
      actorUserId: created.id,
      action: "CLIENT_ACCOUNT_REGISTERED",
      entityType: "user",
      entityId: created.id,
      metadata: { email: created.email },
    });

    const res = NextResponse.json(
      {
        status: "AUTHENTICATED",
        user: {
          id: created.id,
          email: created.email,
          fullName: created.fullName,
          role: "CLIENT",
        },
      },
      { status: 201 },
    );
    attachSessionCookie(res, token, undefined, protection);
    return res;
  } catch {
    return NextResponse.json({ error: "No fue posible crear tu cuenta de cliente." }, { status: 500 });
  }
}

export const POST = observeRoute("POST /api/public/client-signup", handlePOST);
