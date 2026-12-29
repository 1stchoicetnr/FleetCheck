import { NextRequest, NextResponse } from "next/server";
import {
  clearHandoffCookieOptions,
  exchangeHandoffToken,
  handoffCookieMaxAge,
  handoffCookieOptions,
  HANDOFF_COOKIE,
} from "@/lib/billing-handoff-token";
import { billingSyncApiKey } from "@/lib/server/billing-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function redirectTo(dest: string): NextResponse {
  return new NextResponse(null, {
    status: 307,
    headers: { Location: dest },
  });
}

/** Exchange `?token=` for a 30-minute HttpOnly handoff cookie, then send the driver to Checkout. */
export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token");
  const exchanged = exchangeHandoffToken(
    token,
    billingSyncApiKey(),
    req.nextUrl.searchParams.get("returnUrl")
  );
  if (!exchanged.ok) {
    console.warn("[billing-handoff] token rejected:", exchanged.reason);
    const res = redirectTo(exchanged.dest);
    res.cookies.set(HANDOFF_COOKIE, "", clearHandoffCookieOptions());
    return res;
  }
  const res = redirectTo(exchanged.dest);
  if (token) {
    res.cookies.set(
      HANDOFF_COOKIE,
      token.trim(),
      handoffCookieOptions(handoffCookieMaxAge(exchanged.payload))
    );
  }
  return res;
}
