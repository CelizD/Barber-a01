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
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(8),
    auth: z.string().min(8),
  }),
  tenantSlug: z.string().max(80).optional(),
  clientPhone: z.string().max(32).optional(),
});

const deleteSchema = z.object({
  endpoint: z.string().url(),
});

export async function GET() {
  return NextResponse.json({
    vapidPublicKey: getPublicVapidKey(),
    configured: isWebPushConfigured(),
  });
}

export async function POST(request: Request) {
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
    const saved = await savePushSubscription({
      tenantId: session?.tenantId ?? null,
      tenantSlug: parsed.data.tenantSlug ?? null,
      userId: session?.sub ?? null,
      clientPhone: parsed.data.clientPhone ?? null,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      userAgent: request.headers.get("user-agent"),
    });

    return NextResponse.json({ subscriptionId: saved.id }, { status: 201 });
  } catch (err) {
    console.error("[api/push/subscribe POST] error:", err);
    return NextResponse.json({ error: "No se pudo guardar la suscripción push" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const body = await request.json();
    const parsed = deleteSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Endpoint inválido" }, { status: 400 });
    }
    const removed = await removePushSubscription(parsed.data.endpoint);
    return NextResponse.json({ removed });
  } catch (err) {
    console.error("[api/push/subscribe DELETE] error:", err);
    return NextResponse.json({ error: "No se pudo eliminar la suscripción" }, { status: 500 });
  }
}
