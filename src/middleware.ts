import { NextResponse, type NextRequest } from "next/server";
import { browserMutationAllowed } from "@/lib/security/browser-request";
import { isSupportMutationBlocked } from "@/lib/security/support-policy";
import { evaluateHostRoutePolicy } from "@/lib/security/hosts";
import {
  isStaffGateEnabled,
  getStaffGateConfig,
  STAFF_GATE_COOKIE,
  verifyStaffGateToken,
} from "@/lib/security/staff-gate";

function applyStaffSecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export async function middleware(request: NextRequest) {
  const host = request.headers.get("host") ?? request.nextUrl.host;
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/api/") && !browserMutationAllowed(request, pathname)) {
    return NextResponse.json({ error: "Origen no autorizado" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  const decision = evaluateHostRoutePolicy({ host, pathname });

  const isGatePath =
    pathname === "/staff-gate" ||
    pathname === "/api/staff/gate" ||
    pathname === "/api/health";

  const gateEnabled = isStaffGateEnabled();
  if (decision.isStaff && gateEnabled && !getStaffGateConfig() && pathname !== "/api/health") {
    return applyStaffSecurityHeaders(NextResponse.json(
      { error: "Acceso Staff temporalmente no disponible" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    ));
  }
  if (decision.isStaff && !gateEnabled && pathname === "/staff-gate") {
    const res = NextResponse.redirect(new URL("/login", request.url), 307);
    return applyStaffSecurityHeaders(res);
  }

  if (decision.isStaff && gateEnabled && !isGatePath) {
    const gateToken = request.cookies.get(STAFF_GATE_COOKIE)?.value;
    const unlocked = await verifyStaffGateToken(gateToken);
    if (!unlocked) {
      if (pathname.startsWith("/api/")) {
        const res = NextResponse.json(
          { error: "Verificación de acceso Staff requerida" },
          { status: 401 },
        );
        return applyStaffSecurityHeaders(res);
      }
      const res = NextResponse.redirect(new URL("/staff-gate", request.url), 307);
      return applyStaffSecurityHeaders(res);
    }
  }

  if (isSupportMutationBlocked(request.cookies.get("vorantheus_session")?.value, request.method, pathname)) {
    return NextResponse.json({ error: "Los cambios están bloqueados durante el acceso asistido" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  if (decision.action === "block") {
    const res = NextResponse.json({ error: decision.message }, { status: decision.status });
    return decision.isStaff ? applyStaffSecurityHeaders(res) : res;
  }

  if (decision.action === "rewrite") {
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = decision.destination;
    const res = NextResponse.rewrite(rewriteUrl);
    return decision.isStaff ? applyStaffSecurityHeaders(res) : res;
  }

  if (decision.action === "redirect") {
    const target = decision.location.startsWith("http")
      ? decision.location
      : new URL(decision.location, request.url);
    const res = NextResponse.redirect(target, 307);
    return decision.isStaff ? applyStaffSecurityHeaders(res) : res;
  }



  const res = NextResponse.next();
  return decision.isStaff ? applyStaffSecurityHeaders(res) : res;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icons/|icon.svg|manifest.webmanifest|sw.js).*)",
  ],
};
