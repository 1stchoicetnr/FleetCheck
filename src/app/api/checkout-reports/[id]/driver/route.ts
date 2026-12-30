import { toClientReport } from "@/lib/photo-url";
import { type ApiErrorContext, errorResponse, RequestError } from "@/lib/server/api-error";
import {
  correctOwnUnsentReport,
  readOwnCheckoutReport,
} from "@/lib/server/driver-checkout";
import { assertCheckoutSubmitter } from "@/lib/server/request-auth";
import type { DriverCorrectionPatch } from "@/lib/checkout-driver-fix";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx: ApiErrorContext = { route: "driver-check" };
  try {
    const { id } = await params;
    ctx.reportId = id;
    const auth = await assertCheckoutSubmitter(req);
    ctx.userId = auth.userId;
    ctx.userName = auth.name;
    const report = await readOwnCheckoutReport(auth.orgId, id, {
      userId: auth.userId,
      name: auth.name,
    });
    return NextResponse.json(
      { report: toClientReport(report) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return errorResponse(err, "Failed to load this check", ctx);
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx: ApiErrorContext = { route: "driver-correct" };
  try {
    const { id } = await params;
    ctx.reportId = id;
    const auth = await assertCheckoutSubmitter(req);
    ctx.userId = auth.userId;
    ctx.userName = auth.name;
    const body = (await req.json().catch(() => ({}))) as DriverCorrectionPatch;
    if (!body || typeof body !== "object") {
      throw new RequestError("Send the fields to correct.", 400);
    }
    const report = await correctOwnUnsentReport(
      auth.orgId,
      id,
      { userId: auth.userId, name: auth.name },
      body
    );
    return NextResponse.json({ report: toClientReport(report) });
  } catch (err) {
    return errorResponse(err, "Failed to save this check", ctx);
  }
}
