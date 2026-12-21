import { unsubscribeEmail } from "@/modules/loyalty/campaigns";
export const dynamic = "force-dynamic";
const page = (body: string, status = 200) =>
  new Response(
    "<!doctype html><html lang='es'><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>Preferencias de correo</title><body><main>" +
      body +
      "</main></body></html>",
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
      },
    },
  );
export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get("token") ?? "";
  if (!/^[A-Za-z0-9_.-]{20,2048}$/.test(token)) return page("<p>Enlace inválido.</p>", 400);
  return page(
    "<h1>Dejar de recibir promociones</h1><form method='post'><input type='hidden' name='token' value='" +
      token +
      "'><button>Confirmar baja</button></form>",
  );
}
export async function POST(req: Request) {
  try {
    const token = String((await req.formData()).get("token") ?? "");
    if (token.length > 2048) throw Error();
    await unsubscribeEmail(token);
    return page(
      "<h1>Preferencia guardada</h1><p>Ya no recibirás promociones por correo de esta barbería.</p>",
    );
  } catch {
    return page(
      "<p>Enlace inválido o vencido. Actualiza tus preferencias desde el portal.</p>",
      400,
    );
  }
}
