import { NextResponse, type NextRequest } from "next/server";
import { evaluateHostRoutePolicy, verifyStaffBasicAuth } from "@/lib/security/hosts";

function applyStaffSecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export function middleware(request: NextRequest) {
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const { pathname } = request.nextUrl;

  const decision = evaluateHostRoutePolicy({ host, pathname });

  if (decision.isStaff && pathname !== "/api/health") {
    const basicCheck = verifyStaffBasicAuth(request.headers.get("authorization"));
    if (basicCheck.required && !basicCheck.authorized) {
      const res = new NextResponse("Acceso restringido a Staff", {
        status: 401,
        headers: {
          "WWW-Authenticate": 'Basic realm="Vorantheus Staff", charset="UTF-8"',
        },
      });
      return applyStaffSecurityHeaders(res);
    }
  }

  if (decision.action === "block") {
    const res = NextResponse.json({ error: decision.message }, { status: decision.status });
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
