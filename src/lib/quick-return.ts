import {
  applyPowertrainToForm,
  createEmptyInspectionForm,
  inferPowertrain,
  type CheckoutInspectionForm,
  type FuelGauge,
  type Powertrain,
} from "./inspection-form";
import type { CheckoutType, PhotoAngle, PhotoStep } from "./types";

/** Stored API/DB value stays `check_in`. User-facing name is Return. */
export const QUICK_RETURN_TYPE: CheckoutType = "check_in";

/** Dash photo that shows mileage and fuel. */
export const QUICK_RETURN_DASH_ANGLE: PhotoAngle = "odometer_fuel";

export function isQuickReturn(type: unknown): boolean {
  return type === QUICK_RETURN_TYPE;
}

/** Driver- and office-facing handoff label. Check out stays Check out. */
export function checkoutTypeLabel(type: unknown): "Return" | "Check out" {
  return isQuickReturn(type) ? "Return" : "Check out";
}

export function checkoutTypeLabelLower(type: unknown): "return" | "check-out" {
  return isQuickReturn(type) ? "return" : "check-out";
}

/**
 * Quick Return only requires the dash photo. Other walkaround slots stay on
 * the list as optional extras so a driver can attach a note photo.
 */
export function photoStepsForCheck(type: unknown, steps: PhotoStep[]): PhotoStep[] {
  if (!isQuickReturn(type)) return steps;
  return steps.map((step) => ({
    ...step,
    required: step.angle === QUICK_RETURN_DASH_ANGLE,
  }));
}

export function dispatcherRequiredFor(type: unknown): boolean {
  return !isQuickReturn(type);
}

export function signatureRequiredFor(type: unknown): boolean {
  return !isQuickReturn(type);
}

export function precheckRequiredFor(type: unknown): boolean {
  return !isQuickReturn(type);
}

/** Minimal inspection form stored on a Quick Return: fuel and optional notes. */
export function quickReturnInspectionForm(input: {
  make?: string;
  model?: string;
  powertrain?: Powertrain | string | null;
  fuelGauge?: FuelGauge | "";
  notes?: string;
  inspectedAt?: string;
}): CheckoutInspectionForm {
  const powertrain = inferPowertrain(input.make, input.model, input.powertrain);
  const form = applyPowertrainToForm(
    {
      ...createEmptyInspectionForm(powertrain, { inspectedAt: input.inspectedAt }),
      fuelGauge: powertrain === "ev" ? "" : input.fuelGauge || "",
      additionalComments: (input.notes ?? "").trim(),
    },
    powertrain
  );
  return form;
}

export function quickReturnFuelError(
  form: CheckoutInspectionForm | undefined,
  powertrain: Powertrain
): string | undefined {
  if (powertrain === "ev") return undefined;
  const gauge = form?.fuelGauge;
  if (
    gauge === "full" ||
    gauge === "three_quarter" ||
    gauge === "half" ||
    gauge === "quarter" ||
    gauge === "empty"
  ) {
    return undefined;
  }
  return "Choose the fuel level.";
}

export function returnNotes(form?: CheckoutInspectionForm | null): string {
  return (form?.additionalComments ?? "").trim();
}
