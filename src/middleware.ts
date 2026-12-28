import { NextRequest, NextResponse } from "next/server";
import { adminDeniedRedirect, adminPageAllowed } from "@/lib/admin-gate";
import { SESSION_COOKIE } from "@/lib/server/auth-tokens";
import { OFFICE_COOKIE } from "@/lib/server/office-token";
import { resolveRequestAuth } from "@/lib/server/request-auth";

/**
 * /admin pages: legacy Office PIN cookie, or a signed-in Manager / Owner.
 * A missing Office PIN must not bounce account users back to /office.
 */
export async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if ((path === "/" || path === "/checkout") && req.nextUrl.searchParams.has("token")) {
    const next = req.nextUrl.clone();
    next.pathname = "/api/billing-handoff";
    return NextResponse.redirect(next);
  }
  if (path === "/" || path === "/checkout") return NextResponse.next();
  const allowed = await adminPageAllowed({
    officeCookie: req.cookies.get(OFFICE_COOKIE)?.value,
    sessionCookie: req.cookies.get(SESSION_COOKIE)?.value,
    lookupSessionRole: async () => {
      const auth = await resolveRequestAuth(req);
      return auth.role;
    },
  });
  if (allowed) return NextResponse.next();
  return NextResponse.redirect(new URL(adminDeniedRedirect(req.nextUrl.pathname), req.url));
}

export const config = {
  matcher: ["/", "/checkout", "/admin", "/admin/:path*"],
  runtime: "nodejs",
};
