import { RAD_CAB_COMPANY_ID } from "@/lib/companies";
import { checkoutAppOrigin } from "@/lib/checkout-slack";
import { mapReportToBillingRecord } from "@/lib/billing-sync-map";
import type { CheckoutReport } from "@/lib/types";
import { billingSyncConfigured } from "./billing-config";
import { pushBillingRecords } from "./billing-client";

/** Push one finished check. Never throws — a Billing outage must not fail the driver's submit. */
export async function pushReportToBilling(
  report: CheckoutReport,
  origin?: string | null
): Promise<void> {
  if (!billingSyncConfigured()) return;
  if (report.companyId !== RAD_CAB_COMPANY_ID) return;
  try {
    const record = mapReportToBillingRecord(report, checkoutAppOrigin(origin));
    const result = await pushBillingRecords([record]);
    if (result.errors.length) {
      console.log(
        `[billing-sync] report=${report.id} result=push-error errors=${result.errors.length}`
      );
    } else {
      console.log(
        `[billing-sync] report=${report.id} result=pushed inserted=${result.inserted} updated=${result.updated} skipped=${result.skipped}`
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 160) : "push";
    console.log(`[billing-sync] report=${report.id} result=push-failed error=${message}`);
  }
}
