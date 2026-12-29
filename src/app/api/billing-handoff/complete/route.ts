import { NextResponse } from "next/server";
import { clearHandoffCookieOptions, HANDOFF_COOKIE } from "@/lib/billing-handoff-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Drop the Billing handoff cookie after the check is submitted and the driver returns. */
export async function POST() {
  const res = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  res.cookies.set(HANDOFF_COOKIE, "", clearHandoffCookieOptions());
  return res;
}
