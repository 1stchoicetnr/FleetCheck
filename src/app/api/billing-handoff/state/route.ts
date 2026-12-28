import { NextRequest, NextResponse } from "next/server";
import { handoffStateFromPayload, HANDOFF_COOKIE, verifyHandoffToken } from "@/lib/billing-handoff-token";
import { billingSyncApiKey } from "@/lib/server/billing-config";
import { pullBillingDrivers, pullBillingVehicles } from "@/lib/server/billing-client";
import { resolveRequestAuth } from "@/lib/server/request-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function cookieValue(req: Request, name: string): string | undefined {
  const raw = req.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

/** Non-secret handoff UI state plus live Billing driver types when configured. */
export async function GET(req: NextRequest) {
  const verified = verifyHandoffToken(cookieValue(req, HANDOFF_COOKIE), billingSyncApiKey());
  const auth = await resolveRequestAuth(req);
  const [drivers, vehicles] = await Promise.all([pullBillingDrivers(), pullBillingVehicles()]);
  return NextResponse.json(
    {
      handoff: verified.ok ? handoffStateFromPayload(verified.payload) : null,
      driverType: auth.billingDriverType ?? null,
      drivers: drivers ?? [],
      hourly_recommended_units: vehicles?.hourly_recommended_units ?? [],
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
