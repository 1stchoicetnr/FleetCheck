import { missingRequiredPhotos } from "./checkout-completion";
import { driverUploadMessage } from "./delivery-status";
import { photoStepsForClient, stuckReason } from "./legacy-checkout";
import { photoAngleLabel } from "./photo-flags";
import { driverPhotoWindowClosed } from "./photo-window";
import { signatureRequiredFor } from "./quick-return";
import type { CheckoutReport, PhotoStep } from "./types";

export const UNSENT_NEW_CHECK_NOTE =
  "An unsent check does not stop you from starting a new check.";

export const SEND_WITHOUT_PHOTOS_LABEL = "Send to office without missing photos";

/** Photo names still missing on a stored check. */
export function missingPhotoNamesForReport(
  report: Pick<CheckoutReport, "photos" | "inspectionForm" | "idempotencyKey" | "createdAt" | "type">,
  steps: PhotoStep[]
): string[] {
  return missingRequiredPhotos(report, photoStepsForClient(report, steps)).map((angle) =>
    photoAngleLabel(angle)
  );
}

/** Why a server-only unsent check is still waiting. */
export function serverUnsentReason(
  report: Pick<
    CheckoutReport,
    | "photos"
    | "inspectionForm"
    | "idempotencyKey"
    | "createdAt"
    | "type"
    | "sentAt"
    | "archivedAt"
    | "signatureDataUrl"
    | "odometer"
    | "dispatcherName"
    | "deliveryNote"
  >,
  steps: PhotoStep[] | undefined,
  now = Date.now()
): string {
  if (report.sentAt) return "";
  const missing = steps ? missingPhotoNamesForReport(report, steps) : [];
  if (missing.length > 0) {
    const names = missing.join(", ");
    return missing.length === 1
      ? `Missing photo: ${names}.`
      : `Missing photos: ${names}.`;
  }
  if (signatureRequiredFor(report.type) && !report.signatureDataUrl?.trim()) {
    return "Not sent. Here's what's missing: the signature. Open the check and sign it.";
  }
  const stuck = steps ? stuckReason(report, steps, now) : undefined;
  if (stuck) return stuck;
  if (report.deliveryNote?.trim()) return report.deliveryNote.trim();
  return "Not sent yet.";
}

export function annotateUnsentReport<T extends CheckoutReport>(
  report: T,
  steps: PhotoStep[] | undefined,
  now = Date.now()
): T {
  if (report.sentAt || report.archivedAt) return report;
  const missingPhotoNames = steps ? missingPhotoNamesForReport(report, steps) : [];
  return {
    ...report,
    missingPhotoNames: missingPhotoNames.length > 0 ? missingPhotoNames : undefined,
    unsentReason: serverUnsentReason(report, steps, now),
  };
}

/** Local outbox copy: the stored lastError, in driver words. */
export function localUnsentReason(lastError: string | undefined): string | undefined {
  const text = (lastError ?? "").trim();
  if (!text) return undefined;
  return driverUploadMessage(text);
}

export function photoWindowClosedForCheck(createdAt: string | undefined, now = Date.now()): boolean {
  return driverPhotoWindowClosed(createdAt, now);
}

export function stillFailingNote(reason: string | undefined): string {
  const text = (reason ?? "").trim();
  if (text) return text;
  return "This check is still not sent.";
}
