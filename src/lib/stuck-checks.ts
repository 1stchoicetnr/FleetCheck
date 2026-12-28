import { missingRequiredPhotos } from "./checkout-completion";
import { isStuckUpload } from "./delivery-status";
import { photoStepsForClient, stuckReason } from "./legacy-checkout";
import type { CheckoutReport, PhotoStep } from "./types";
import { formatUnitLabel } from "./utils";

/** A check counts as stuck once it has sat unsent this long. */
export const STUCK_AFTER_MS = 30 * 60 * 1000;
export const STUCK_LOOKBACK_DAYS = 14;

/** Compact office-banner row for a check that is still uploading. */
export interface StuckUploadSummary {
  id: string;
  unitNumber: string;
  plate?: string;
  driverName: string;
}

/** How many unit/driver labels the office banner lists before "+ N more". */
export const STUCK_BANNER_PREVIEW_LIMIT = 3;

export function stuckUploadSummary(report: {
  id: string;
  unitNumber?: string | null;
  plate?: string | null;
  driverName?: string | null;
}): StuckUploadSummary {
  return {
    id: report.id,
    unitNumber: report.unitNumber?.trim() ?? "",
    plate: report.plate?.trim() || undefined,
    driverName: report.driverName?.trim() ?? "",
  };
}

/** Stuck uploads from the full report set, not the current office page. */
export function stuckUploadsFromReports(
  reports: Array<{
    id: string;
    unitNumber?: string | null;
    plate?: string | null;
    driverName?: string | null;
    createdAt: string;
    sentAt?: string | null;
    archivedAt?: string | null;
  }>,
  now = Date.now()
): StuckUploadSummary[] {
  return reports
    .filter((report) => isStuckUpload(report, now))
    .sort(
      (a, b) =>
        Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id)
    )
    .map((report) => stuckUploadSummary(report));
}

export function stuckUploadLabel(
  check: Pick<StuckUploadSummary, "unitNumber" | "plate" | "driverName">
): string {
  const unit = formatUnitLabel(check.unitNumber, check.plate);
  const driver = check.driverName.trim() || "Unknown driver";
  return `${unit} — ${driver}`;
}

/**
 * Office `/office` banner copy. Empty when nothing is stuck.
 * One check names the unit and driver; several list the first few, then "+ N more".
 */
export function formatStuckUploadBanner(
  checks: Array<Pick<StuckUploadSummary, "unitNumber" | "plate" | "driverName">>
): string {
  const count = checks.length;
  if (count === 0) return "";
  const noun = count === 1 ? "check" : "checks";
  const shown = checks.slice(0, STUCK_BANNER_PREVIEW_LIMIT).map(stuckUploadLabel);
  const extra = count - shown.length;
  const who = extra > 0 ? `${shown.join("; ")}; + ${extra} more` : shown.join("; ");
  return `${count} ${noun} stuck uploading for more than 30 minutes: ${who}`;
}

export interface StuckCheckRow {
  id: string;
  unit: string;
  driver: string;
  /** When the server first saw the check. */
  createdAt: string;
  /** When the driver did it (shown time). */
  completedAt: string;
  sentAt?: string;
  missingPhotos: number;
  hoursWaiting: number;
  reason: string;
}

/**
 * Unsent stuck checks are listed with no lookback so every banner flag can be
 * opened. Sent-without-photos stays on the recent window.
 */
export function stuckPageReportSets<
  T extends { createdAt: string; sentAt?: string | null; archivedAt?: string | null },
>(reports: T[], now = Date.now()): { forStuck: T[]; forSentWithoutPhotos: T[] } {
  const since = now - STUCK_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
  return {
    forStuck: reports.filter((report) => !report.archivedAt && !report.sentAt),
    forSentWithoutPhotos: reports.filter((report) => Date.parse(report.createdAt) > since),
  };
}

export type StuckCandidate = Pick<
  CheckoutReport,
  | "id"
  | "unitNumber"
  | "plate"
  | "driverName"
  | "companyId"
  | "createdAt"
  | "completedAt"
  | "sentAt"
  | "archivedAt"
  | "idempotencyKey"
  | "inspectionForm"
  | "photos"
  | "type"
>;

/**
 * Read-only office view: checks that never reached "sent" (stuck), and checks
 * that were sent while required photos were missing.
 */
export function classifyStuckChecks(
  reports: StuckCandidate[],
  stepsFor: (companyId: string) => PhotoStep[] | undefined,
  now = Date.now()
): { stuck: StuckCheckRow[]; sentWithoutPhotos: StuckCheckRow[] } {
  const stuck: StuckCheckRow[] = [];
  const sentWithoutPhotos: StuckCheckRow[] = [];
  for (const report of reports) {
    if (report.archivedAt) continue;
    const steps = stepsFor(report.companyId);
    const missing = steps
      ? missingRequiredPhotos(report, photoStepsForClient(report, steps)).length
      : 0;
    const created = Date.parse(report.createdAt);
    const waitingMs = Number.isFinite(created) ? now - created : 0;
    const row: StuckCheckRow = {
      id: report.id,
      unit: report.unitNumber,
      driver: report.driverName,
      createdAt: report.createdAt,
      completedAt: report.completedAt,
      sentAt: report.sentAt || undefined,
      missingPhotos: missing,
      hoursWaiting: Math.round((waitingMs / 3_600_000) * 10) / 10,
      reason: "",
    };
    if (!report.sentAt) {
      if (waitingMs < STUCK_AFTER_MS) continue;
      row.reason =
        stuckReason(report, steps, now) ||
        (missing > 0 ? `Missing ${missing} photo${missing === 1 ? "" : "s"}` : "Not sent yet");
      stuck.push(row);
    } else if (missing > 0) {
      row.reason = `Sent without ${missing} required photo${missing === 1 ? "" : "s"}`;
      sentWithoutPhotos.push(row);
    }
  }
  return { stuck, sentWithoutPhotos };
}
