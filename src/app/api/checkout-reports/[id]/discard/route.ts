import { toClientReport } from "@/lib/photo-url";
import { type ApiErrorContext, errorResponse } from "@/lib/server/api-error";
import { discardOwnUnsentReport } from "@/lib/server/driver-checkout";
import { assertCheckoutSubmitter } from "@/lib/server/request-auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx: ApiErrorContext = { route: "driver-discard" };
  try {
    const { id } = await params;
    ctx.reportId = id;
    const auth = await assertCheckoutSubmitter(req);
    ctx.userId = auth.userId;
    ctx.userName = auth.name;
    const report = await discardOwnUnsentReport(auth.orgId, id, {
      userId: auth.userId,
      name: auth.name,
    });
    console.log(`[checkout-discard] report=${id} result=archived`);
    return NextResponse.json({ report: toClientReport(report) });
  } catch (err) {
    return errorResponse(err, "Failed to discard this check", ctx);
  }
}
