import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth/session";
import {
  getPublicVapidKey,
  isWebPushConfigured,
  removePushSubscription,
  savePushSubscription,
} from "@/modules/push/service";

const subscribeSchema = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({
    p256dh: z.string().min(8).max(256),
    auth: z.string().min(8).max(256),
  }),
  tenantSlug: z.string().max(80).optional(),
  clientPhone: z.string().max(32).optional(),
});

const deleteSchema = z.object({
  endpoint: z.string().url().max(2048),
});

export async function GET() {
  return NextResponse.json({
    vapidPublicKey: getPublicVapidKey(),
    configured: isWebPushConfigured(),
  });
}

export async function POST(request: Request) {
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  try {
    const body = await request.json();
    const parsed = subscribeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Suscripción push inválida", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const session = await getSession();
    if (session?.impersonatedByAdminId)
      return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
    if (!session) return NextResponse.json({ error: "Inicia sesión para activar notificaciones" }, { status: 401 });
    const saved = await savePushSubscription({
      tenantId: session?.tenantId ?? null,
      tenantSlug: null,
      userId: session?.sub ?? null,
      clientPhone: null,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      userAgent: request.headers.get("user-agent"),
    });

    return NextResponse.json({ subscriptionId: saved.id }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "No se pudo guardar la suscripción push" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  try {
    const body = await request.json();
    const parsed = deleteSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Endpoint inválido" }, { status: 400 });
    }
    const session = await getSession();
    if (session?.impersonatedByAdminId)
      return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
    if (!session) return NextResponse.json({ error: "Inicia sesión para desactivar notificaciones" }, { status: 401 });
    const removed = await removePushSubscription(parsed.data.endpoint, session?.sub ?? null);
    return NextResponse.json({ removed });
  } catch {
    return NextResponse.json({ error: "No se pudo eliminar la suscripción" }, { status: 500 });
  }
}
