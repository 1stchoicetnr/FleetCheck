import type { CheckoutOutboxItem } from "./checkout-idempotency";
import type { CheckoutInspectionForm } from "./inspection-form";
import type { CheckoutDraft, CheckoutReport, PhotoAngle } from "./types";

export type CheckoutFixKind = "header" | "odometer" | "signature" | "inspect" | "photos" | "check";

const SUBSTANTIVE_FORM_KEYS = [
  "cloverSerial",
  "checks",
  "interiorClean",
  "exteriorClean",
  "treadLevel",
  "treadByTire",
  "trafficLight",
  "trafficNote",
  "fuelGauge",
  "damage",
  "issueFlags",
] as const;

function stable(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/** True when Precheck answers changed enough that the driver must sign again. */
export function inspectionAnswersChanged(
  before: CheckoutInspectionForm | undefined,
  after: CheckoutInspectionForm | undefined
): boolean {
  if (!before && !after) return false;
  if (!before || !after) return true;
  return SUBSTANTIVE_FORM_KEYS.some((key) => stable(before[key]) !== stable(after[key]));
}

export function checkoutFixQuery(kind: CheckoutFixKind): string {
  switch (kind) {
    case "header":
      return "fix=header";
    case "odometer":
      return "focus=odometer";
    case "signature":
      return "fix=signature";
    case "inspect":
      return "fix=inspect";
    case "photos":
      return "fix=photos";
    case "check":
      return "fix=1";
    default: {
      const neverKind: never = kind;
      return neverKind;
    }
  }
}

export function checkoutFixHrefFor(draftId: string, kind: CheckoutFixKind): string {
  return `/checkout/${draftId}?${checkoutFixQuery(kind)}`;
}

export function serverFixDraftId(reportId: string): string {
  return `fix-${reportId}`;
}

/** Rebuild a local draft from the queued outbox copy after the draft was cleared. */
export function checkoutDraftFromOutbox(
  item: CheckoutOutboxItem,
  driverId: string
): CheckoutDraft {
  const photos: Partial<Record<PhotoAngle, string>> = {};
  const photoFlags: NonNullable<CheckoutDraft["photoFlags"]> = {};
  for (const photo of item.photos) {
    photos[photo.angle] = photo.dataUrl;
    photoFlags[photo.angle] = {
      flaggedDamage: Boolean(photo.flaggedDamage),
      damageNote: photo.damageNote,
      qualityNote: photo.qualityNote,
      qualityOverride: photo.qualityOverride,
      qualityOverrideReason: photo.qualityOverrideReason,
      knownDamageId: photo.knownDamageId,
      knownDamageAnswer: photo.knownDamageAnswer,
      knownDamageAnsweredAt: photo.knownDamageAnsweredAt,
      damageSpot: photo.damageSpot,
    };
  }
  return {
    id: item.draftId,
    companyId: item.companyId,
    vehicleId: item.vehicleId,
    type: item.type,
    driverId: item.driverUserId || driverId,
    driverName: item.driverName,
    dispatcherName: item.dispatcherName,
    odometer: String(item.odometer ?? ""),
    year: String(item.year ?? ""),
    make: item.make,
    model: item.model,
    photos,
    photoFlags,
    inspectionForm: item.inspectionForm,
    signatureDataUrl: item.signatureDataUrl,
    signedAt: item.signedAt,
    unitNumber: item.unitNumber,
    plate: item.plate,
    confirmedVehicleId: item.vehicleId,
    updatedAt: item.signedAt || item.createdAt,
    serverReportId: item.serverReportId,
    idempotencyKey: item.id,
  };
}

/** Rebuild a local draft from an unsent server report the driver owns. */
export function checkoutDraftFromReport(
  report: CheckoutReport,
  driverId: string
): CheckoutDraft {
  const photos: Partial<Record<PhotoAngle, string>> = {};
  for (const photo of report.photos) {
    if (photo.dataUrl) photos[photo.angle] = photo.dataUrl;
  }
  return {
    id: serverFixDraftId(report.id),
    companyId: report.companyId,
    vehicleId: report.vehicleId,
    type: report.type,
    driverId: report.driverUserId || driverId,
    driverName: report.driverName,
    dispatcherName: report.dispatcherName,
    odometer: String(report.odometer ?? ""),
    year: String(report.year ?? ""),
    make: report.make,
    model: report.model,
    photos,
    inspectionForm: report.inspectionForm,
    signatureDataUrl: report.signatureDataUrl,
    signedAt: report.signedAt,
    unitNumber: report.unitNumber,
    plate: report.plate,
    confirmedVehicleId: report.vehicleId,
    updatedAt: report.createdAt,
    serverReportId: report.id,
    idempotencyKey: report.idempotencyKey,
  };
}

export interface DriverCorrectionPatch {
  dispatcherName?: string;
  unitNumber?: string;
  year?: number;
  make?: string;
  model?: string;
  odometer?: number;
  inspectionForm?: CheckoutInspectionForm;
  signatureDataUrl?: string;
}

/** Fields a driver may send when correcting their own unsent server check. */
export function driverCorrectionFromDraft(input: {
  dispatcherName?: string;
  unitNumber?: string;
  year?: string | number;
  make?: string;
  model?: string;
  odometer?: string | number;
  inspectionForm?: CheckoutInspectionForm;
  signatureDataUrl?: string;
}): DriverCorrectionPatch {
  const year = Number(input.year);
  const odometer = Number(input.odometer);
  return {
    dispatcherName: input.dispatcherName,
    unitNumber: input.unitNumber,
    year: Number.isFinite(year) ? year : undefined,
    make: input.make,
    model: input.model,
    odometer: Number.isFinite(odometer) ? odometer : undefined,
    inspectionForm: input.inspectionForm,
    signatureDataUrl: input.signatureDataUrl,
  };
}
