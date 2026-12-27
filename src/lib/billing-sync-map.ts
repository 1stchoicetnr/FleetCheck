import { fuelGaugeLabel } from "./checkout-slack";
import { inspectionFormFlagsReport } from "./inspection-form";
import { odometerMismatchNotes, photoAngleLabel, reportHasPhotoDamage } from "./photo-flags";
import { clientPhotoSrc } from "./photo-url";
import { checkoutReportLinks } from "./checkout-slack";
import type { CheckoutReport } from "./types";
import { normalizeBillingUnitNumber } from "./billing-unit";

export interface BillingSyncPhoto {
  label: string;
  url: string;
}

export interface BillingSyncRecord {
  report_id: string;
  type: "start_of_shift" | "end_of_shift";
  unit_number: string;
  unit_raw: string;
  plate?: string;
  driver: string;
  dispatcher?: string | null;
  odometer: number;
  fuel: string;
  result: string;
  inspection_time: string;
  damage: boolean;
  check_issue: boolean;
  odometer_mismatch: boolean;
  pdf?: string;
  photos: BillingSyncPhoto[];
  notes: string;
}

export interface BillingSyncPushResult {
  inserted: number;
  updated: number;
  skipped: number;
  unmatched_drivers: string[];
  errors: string[];
}

export function emptyBillingSyncResult(): BillingSyncPushResult {
  return { inserted: 0, updated: 0, skipped: 0, unmatched_drivers: [], errors: [] };
}

export function billingSyncConfigured(apiKey: string | undefined | null): boolean {
  return Boolean(apiKey && apiKey.trim());
}

function absoluteUrl(origin: string, path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  const base = origin.replace(/\/$/, "");
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

function inspectionHasCheckIssue(report: CheckoutReport): boolean {
  const form = report.inspectionForm;
  if (!form) return false;
  if (form.trafficLight === "yellow" || form.trafficLight === "red") return true;
  if (form.checks && inspectionFormFlagsReport(form)) return true;
  return Object.values(form.checks ?? {}).some((check) => check?.result === "not_ok");
}

function billingResult(report: CheckoutReport): string {
  if (report.reviewStatus === "fail" || report.flagged) return "FAIL";
  if (inspectionHasCheckIssue(report) || reportHasPhotoDamage(report)) return "FAIL";
  return "PASS";
}

function billingNotes(report: CheckoutReport): string {
  const parts = [
    report.inspectionForm?.additionalComments,
    report.inspectionForm?.trafficNote,
    report.reviewNotes,
    report.newDamageNotes,
  ]
    .map((part) => (part ?? "").trim())
    .filter(Boolean);
  return [...new Set(parts)].join(" · ");
}

/** Map a FleetCheck checkout report onto Rad Cab Billing's `/api/sync/fleetcheck` record. */
export function mapReportToBillingRecord(
  report: CheckoutReport,
  origin: string
): BillingSyncRecord {
  const links = checkoutReportLinks(report.id, origin);
  const photos = (report.photos ?? [])
    .filter((photo) => photo.angle)
    .map((photo) => {
      const src = clientPhotoSrc(report.id, photo.angle, photo.dataUrl || "stored");
      return {
        label: photoAngleLabel(photo.angle),
        url: absoluteUrl(origin, src || `/api/checkout-reports/${encodeURIComponent(report.id)}/photos/${encodeURIComponent(photo.angle)}`),
      };
    });
  const dispatcher = (report.dispatcherName ?? "").trim();
  return {
    report_id: report.id,
    type: report.type === "check_in" ? "end_of_shift" : "start_of_shift",
    unit_number: normalizeBillingUnitNumber(report.unitNumber) || report.unitNumber,
    unit_raw: report.unitNumber,
    ...(report.plate ? { plate: report.plate } : {}),
    driver: report.driverName,
    dispatcher: dispatcher ? dispatcher : null,
    odometer: report.odometer,
    fuel: fuelGaugeLabel(report.inspectionForm),
    result: billingResult(report),
    inspection_time: report.completedAt || report.createdAt,
    damage: reportHasPhotoDamage(report),
    check_issue: inspectionHasCheckIssue(report),
    odometer_mismatch: odometerMismatchNotes(report.photos).length > 0,
    pdf: links.pdf,
    photos,
    notes: billingNotes(report),
  };
}

export function mergeBillingSyncResults(
  parts: BillingSyncPushResult[]
): BillingSyncPushResult {
  const merged = emptyBillingSyncResult();
  for (const part of parts) {
    merged.inserted += part.inserted;
    merged.updated += part.updated;
    merged.skipped += part.skipped;
    merged.unmatched_drivers.push(...part.unmatched_drivers);
    merged.errors.push(...part.errors);
  }
  merged.unmatched_drivers = [...new Set(merged.unmatched_drivers)];
  return merged;
}
