import { missingCheckoutFieldLabels, missingCheckoutFieldsError } from "@/lib/checkout-missing";
import {
  driverMayCorrectUnsentCheck,
  driverMayDiscardUnsentCheck,
  driverMayReadOwnCheck,
  type DriverCheckActor,
} from "@/lib/checkout-driver-access";
import {
  driverCorrectionFromDraft,
  inspectionAnswersChanged,
  type DriverCorrectionPatch,
} from "@/lib/checkout-driver-fix";
import { photoStepsForCompany, usesClover } from "@/lib/company-settings";
import { inferPowertrain, validateInspectionForm, withAppResult } from "@/lib/inspection-form";
import { annotateUnsentReport } from "@/lib/my-check-failure";
import { odometerForStorage, serverOdometerError } from "@/lib/odometer-input";
import { photoStepsForClient } from "@/lib/legacy-checkout";
import {
  isQuickReturn,
  quickReturnFuelError,
  quickReturnInspectionForm,
  signatureRequiredFor,
} from "@/lib/quick-return";
import type { CheckoutReport } from "@/lib/types";
import {
  SharedBackendError,
  getPublicCompanySettings,
  getReport,
  getVehicle,
  saveReport,
  setReportArchived,
} from "./checkout-repo";

const SIGNATURE_RE = /^data:image\/(png|jpeg|webp);base64,/;

function refuse(decision: { ok: false; status: 403 | 409; error: string }): never {
  throw new SharedBackendError(decision.error, decision.status);
}

export async function annotateMyReports(
  orgId: string,
  reports: CheckoutReport[]
): Promise<CheckoutReport[]> {
  const settings = await getPublicCompanySettings(orgId);
  const now = Date.now();
  return reports.map((report) => {
    if (report.sentAt) return report;
    const steps = photoStepsForClient(
      report,
      photoStepsForCompany(settings, report.companyId)
    );
    return annotateUnsentReport(report, steps, now);
  });
}

export async function readOwnCheckoutReport(
  orgId: string,
  id: string,
  actor: DriverCheckActor
): Promise<CheckoutReport> {
  const existing = await getReport(orgId, id);
  if (!existing) throw new SharedBackendError("Checkout report not found", 404);
  const decision = driverMayReadOwnCheck(existing, actor);
  if (!decision.ok) refuse(decision);
  if (existing.sentAt) return existing;
  const [annotated] = await annotateMyReports(orgId, [existing]);
  return annotated ?? existing;
}

export async function correctOwnUnsentReport(
  orgId: string,
  id: string,
  actor: DriverCheckActor,
  patch: DriverCorrectionPatch
): Promise<CheckoutReport> {
  const existing = await getReport(orgId, id);
  if (!existing) throw new SharedBackendError("Checkout report not found", 404);
  const decision = driverMayCorrectUnsentCheck(existing, actor);
  if (!decision.ok) refuse(decision);

  const next = driverCorrectionFromDraft({
    dispatcherName: patch.dispatcherName ?? existing.dispatcherName,
    unitNumber: patch.unitNumber ?? existing.unitNumber,
    year: patch.year ?? existing.year,
    make: patch.make ?? existing.make,
    model: patch.model ?? existing.model,
    odometer: patch.odometer ?? existing.odometer,
    inspectionForm: patch.inspectionForm ?? existing.inspectionForm,
    signatureDataUrl: patch.signatureDataUrl ?? existing.signatureDataUrl,
  });

  const odometerError = serverOdometerError(next.odometer);
  if (odometerError) throw new SharedBackendError(odometerError, 400);
  const odometer = odometerForStorage(next.odometer ?? existing.odometer);

  const missing = missingCheckoutFieldLabels({
    companyId: existing.companyId,
    vehicleId: existing.vehicleId,
    unitNumber: next.unitNumber ?? existing.unitNumber,
    make: next.make ?? existing.make,
    model: next.model ?? existing.model,
    driverName: existing.driverName,
    dispatcherName: next.dispatcherName ?? existing.dispatcherName,
    year: next.year ?? existing.year,
    odometer,
    type: existing.type,
  });
  if (missing.length > 0) {
    throw new SharedBackendError(missingCheckoutFieldsError(missing), 400);
  }

  const answersChanged = inspectionAnswersChanged(existing.inspectionForm, next.inspectionForm);
  const signature = (next.signatureDataUrl ?? "").trim();
  if (signatureRequiredFor(existing.type) && !signature) {
    throw new SharedBackendError("Driver signature is required", 400);
  }
  if (answersChanged && signatureRequiredFor(existing.type)) {
    const incoming = (patch.signatureDataUrl ?? "").trim();
    if (!incoming || incoming === (existing.signatureDataUrl ?? "").trim()) {
      throw new SharedBackendError("Sign again after changing the inspection answers.", 400);
    }
  }
  if (signature && (!SIGNATURE_RE.test(signature) || signature.length > 700_000)) {
    throw new SharedBackendError("Signature image is invalid or too large", 400);
  }

  const vehicle = await getVehicle(orgId, existing.vehicleId);
  const powertrain = inferPowertrain(next.make, next.model, vehicle?.powertrain);
  const settings = await getPublicCompanySettings(orgId);
  let inspectionForm = next.inspectionForm ?? existing.inspectionForm;
  if (isQuickReturn(existing.type)) {
    inspectionForm = quickReturnInspectionForm({
      make: next.make,
      model: next.model,
      powertrain,
      fuelGauge: inspectionForm?.fuelGauge,
      notes: inspectionForm?.additionalComments,
      inspectedAt: inspectionForm?.inspectedAt,
    });
    const fuelError = quickReturnFuelError(inspectionForm, powertrain);
    if (fuelError) throw new SharedBackendError(fuelError, 400);
  } else {
    const inspection = validateInspectionForm(inspectionForm, powertrain, {
      includeClover: usesClover(settings, existing.companyId),
      requireIssueReason: false,
    });
    if (!inspection.ok) throw new SharedBackendError(inspection.error, 400);
    inspectionForm = withAppResult({
      ...inspection.form,
      inspectedAt: inspection.form.inspectedAt || existing.inspectionForm?.inspectedAt,
    });
  }

  const saved = await saveReport(orgId, {
    ...existing,
    dispatcherName: String(next.dispatcherName ?? existing.dispatcherName).trim(),
    unitNumber: String(next.unitNumber ?? existing.unitNumber).trim(),
    year: Number(next.year ?? existing.year),
    make: String(next.make ?? existing.make).trim(),
    model: String(next.model ?? existing.model).trim(),
    odometer,
    inspectionForm,
    signatureDataUrl: signature || existing.signatureDataUrl,
    signedAt: existing.signedAt,
    idempotencyKey: existing.idempotencyKey,
    id: existing.id,
  });
  const [annotated] = await annotateMyReports(orgId, [saved]);
  return annotated ?? saved;
}

export async function discardOwnUnsentReport(
  orgId: string,
  id: string,
  actor: DriverCheckActor
): Promise<CheckoutReport> {
  const existing = await getReport(orgId, id);
  if (!existing) throw new SharedBackendError("Checkout report not found", 404);
  const decision = driverMayDiscardUnsentCheck(existing, actor);
  if (!decision.ok) refuse(decision);
  if (existing.archivedAt) return existing;
  return setReportArchived(orgId, id, true);
}
