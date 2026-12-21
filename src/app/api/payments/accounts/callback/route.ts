import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { finishAccountOAuth } from "@/modules/payments/accounts";
export async function GET(request: Request) {
  const url = new URL(request.url);
  // Fixed local redirect; never echo OAuth code, state or provider errors.
  const dest = new URL("/dashboard/owner", url.origin);
  const redirect = (status: string) => {
    dest.searchParams.set("paymentConnection", status);
    return NextResponse.redirect(dest, {
      status: 303,
      headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
  };
  const auth = await requireRole(["OWNER"]);
  if (
    "error" in auth ||
    !auth.session.tenantId ||
    !auth.session.jti ||
    auth.session.impersonatedByAdminId
  )
    return redirect("session_required");
  if (url.searchParams.has("error")) return redirect("cancelled");
  const state = url.searchParams.getAll("state"),
    code = url.searchParams.getAll("code");
  if (state.length !== 1 || code.length !== 1) return redirect("failed");
  try {
    await finishAccountOAuth(
      {
        actorUserId: auth.session.sub,
        tenantId: auth.session.tenantId,
        sessionJti: auth.session.jti,
      },
      state[0],
      code[0],
    );
    return redirect("verified");
  } catch {
    return redirect("failed");
  }
}
