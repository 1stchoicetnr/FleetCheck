import { NextRequest, NextResponse } from "next/server";
import {
  billingHandoffCheckoutPath,
  parseBillingHandoffQuery,
} from "@/lib/billing-query";
import {
  handoffCookieMaxAge,
  handoffCookieOptions,
  handoffStateFromPayload,
  HANDOFF_COOKIE,
  verifyHandoffToken,
} from "@/lib/billing-handoff-token";
import { billingSyncApiKey } from "@/lib/server/billing-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Exchange `?token=` for a 30-minute HttpOnly handoff cookie, then send the driver to Checkout. */
export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token");
  const fallback = parseBillingHandoffQuery(req.nextUrl.searchParams);
  const verified = verifyHandoffToken(token, billingSyncApiKey());
  const dest = verified.ok
    ? billingHandoffCheckoutPath(handoffStateFromPayload(verified.payload))
    : billingHandoffCheckoutPath(fallback);
  const res = NextResponse.redirect(new URL(dest, req.url));
  if (verified.ok) {
    res.cookies.set(
      HANDOFF_COOKIE,
      token!.trim(),
      handoffCookieOptions(handoffCookieMaxAge(verified.payload))
    );
  }
  return res;
}
