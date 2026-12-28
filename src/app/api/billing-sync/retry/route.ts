import { NextRequest, NextResponse } from "next/server";
import { RAD_CAB_COMPANY_ID } from "@/lib/companies";
import { checkoutAppOrigin } from "@/lib/checkout-slack";
import { mapReportToBillingRecord } from "@/lib/billing-sync-map";
import { errorResponse } from "@/lib/server/api-error";
import { slackLinkOrigin } from "@/lib/server/auth-http";
import { billingSyncConfigured } from "@/lib/server/billing-config";
import { pushBillingRecords } from "@/lib/server/billing-client";
import { getReport, listReportPage } from "@/lib/server/checkout-repo";
import { assertOfficeAccess } from "@/lib/server/request-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const auth = await assertOfficeAccess(req);
    if (!billingSyncConfigured()) {
      return NextResponse.json({
        inserted: 0,
        updated: 0,
        skipped: 0,
        unmatched_drivers: [],
        errors: ["Rad Cab Billing sync is not configured."],
      });
    }
    const body = (await req.json().catch(() => ({}))) as { reportId?: unknown };
    const origin = checkoutAppOrigin(slackLinkOrigin(req));
    const reportId = typeof body.reportId === "string" ? body.reportId.trim() : "";
    if (reportId) {
      const report = await getReport(auth.orgId, reportId);
      if (!report) {
        return NextResponse.json({ error: "Checkout report not found" }, { status: 404 });
      }
      const result = await pushBillingRecords([mapReportToBillingRecord(report, origin)]);
      return NextResponse.json(result);
    }
    const page = await listReportPage(auth.orgId, {
      companyId: RAD_CAB_COMPANY_ID,
      status: "all",
      limit: 50,
      offset: 0,
    });
    const records = [];
    for (const row of page.reports) {
      if (!row.sentAt || row.archivedAt) continue;
      const full = (await getReport(auth.orgId, row.id)) ?? row;
      records.push(mapReportToBillingRecord(full, origin));
    }
    const result = await pushBillingRecords(records);
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err, "Could not sync checks to Rad Cab Billing");
  }
}
