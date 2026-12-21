import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { sendPushToUser } from "@/modules/push/service";

export async function POST() {
  const auth = await requireRole(["SUPER_ADMIN", "OWNER", "BARBER", "CLIENT"], "push");
  if ("error" in auth) return auth.error;

  const result = await sendPushToUser(auth.session.sub, {
    title: "Vorantheus Barber — Notificación activa",
    body: `Hola ${auth.session.fullName}, tus alertas push están configuradas correctamente.`,
    url: "/dashboard",
    tag: "vorantheus-test",
  });

  return NextResponse.json({ result });
}
