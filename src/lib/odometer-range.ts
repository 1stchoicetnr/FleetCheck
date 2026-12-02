import { driverUnitLabel } from "./driver-unit.ts";
import { odometerWarning } from "./odometer-prefill.ts";

/**
 * A reading this far from the unit's last accepted odometer, either way,
 * cannot be filed by a driver. 5,000 miles is still allowed (the 1,000-mile
 * warning covers it). 5,001 miles is a hard stop.
 */
export const ODOMETER_HARD_STOP_MILES = 5_000;

/**
 * An earlier check of the same vehicle is not a before photo, a clean-photo
 * baseline, an "already on file" source, or a prior report when its odometer
 * is farther than this from the check being compared. 3,000 miles still counts.
 */
export const ODOMETER_HISTORY_WINDOW_MILES = 3_000;

export const MILEAGE_BLOCK_MESSAGE_RE =
  /^That mileage (looks like |is more than 5,000 miles from )/i;

export function isMileageBlockMessage(message: string | undefined): boolean {
  return MILEAGE_BLOCK_MESSAGE_RE.test((message ?? "").trim());
}

/** No prior reading, or a missing number, is not "far". Both numbers must exist. */
export function odometerNearEnough(
  current: number | null | undefined,
  prior: number | null | undefined,
  windowMiles = ODOMETER_HISTORY_WINDOW_MILES
): boolean {
  if (current == null || prior == null) return true;
  if (!Number.isFinite(current) || !Number.isFinite(prior)) return true;
  return Math.abs(current - prior) <= windowMiles;
}

export function readingIsImpossible(
  entered: number,
  lastMileage: number | null | undefined
): boolean {
  if (lastMileage == null || !Number.isFinite(lastMileage) || !Number.isFinite(entered)) return false;
  return Math.abs(entered - lastMileage) > ODOMETER_HARD_STOP_MILES;
}

/**
 * Office, Manager, and Owner may pass a far reading only after they tap
 * "Yes, this mileage is right". A driver cannot, even if the flag is sent.
 */
export function mileageOverrideAllowed(
  role: string | null | undefined,
  confirmed: boolean | undefined
): boolean {
  return roleMayCorrectOdometer(role) && confirmed === true;
}

/** Office, Manager, and Owner (and the phone roles that map to them) may confirm a far reading. */
export function roleMayCorrectOdometer(role: string | null | undefined): boolean {
  return (
    role === "management" ||
    role === "super_admin" ||
    role === "office" ||
    role === "manager" ||
    role === "owner"
  );
}

export interface MileageCandidate {
  id: string;
  unitNumber: string;
  lastMileage?: number | null;
  fleetId?: string | null;
  archivedAt?: string | null;
}

export interface MileageSuggestion {
  id: string;
  unitNumber: string;
  label: string;
}

export interface MileageAssessment {
  /** Driver cannot continue until they fix the reading or switch units. */
  blocked: boolean;
  /** Tap-through warning. Empty when the reading is fine or when it is blocked. */
  warning: string | null;
  message: string | null;
  suggestion: MileageSuggestion | null;
}

export function mileageLooksLikeMessage(label: string): string {
  return `That mileage looks like ${label}. Switch to ${label}, or fix the reading.`;
}

export function mileageTooFarMessage(lastMileage: number): string {
  const shown = Math.round(lastMileage).toLocaleString("en-US");
  return `That mileage is more than 5,000 miles from this unit's last reading (${shown}). Fix the reading or pick the right unit.`;
}

function sameFleet(fleetId: string | null | undefined, unit: MileageCandidate): boolean {
  if (!fleetId || !unit.fleetId) return true;
  return fleetId === unit.fleetId;
}

/** Closest other unit in this fleet whose last reading is within the hard-stop window. */
export function suggestUnitForReading(
  entered: number,
  vehicleId: string,
  fleetId: string | null | undefined,
  units: readonly MileageCandidate[]
): MileageSuggestion | null {
  let best: { unit: MileageCandidate; gap: number } | null = null;
  for (const unit of units) {
    if (unit.id === vehicleId || unit.archivedAt) continue;
    if (!sameFleet(fleetId, unit)) continue;
    const last = unit.lastMileage;
    if (last == null || !Number.isFinite(last)) continue;
    const gap = Math.abs(entered - last);
    if (gap > ODOMETER_HARD_STOP_MILES) continue;
    if (
      !best ||
      gap < best.gap ||
      (gap === best.gap &&
        driverUnitLabel(unit.unitNumber).localeCompare(driverUnitLabel(best.unit.unitNumber), undefined, {
          numeric: true,
        }) < 0)
    ) {
      best = { unit, gap };
    }
  }
  if (!best) return null;
  return {
    id: best.unit.id,
    unitNumber: best.unit.unitNumber,
    label: driverUnitLabel(best.unit.unitNumber),
  };
}

/**
 * First check of a unit (no last reading) is allowed.
 * A jump of 1,000 miles or a lower reading still only warns.
 * More than 5,000 miles either way blocks every role until an explicit confirm.
 */
export function assessMileage(input: {
  entered: number;
  lastMileage?: number | null;
  vehicleId: string;
  fleetId?: string | null;
  units?: readonly MileageCandidate[];
}): MileageAssessment {
  const warning = odometerWarning(input.entered, input.lastMileage);
  if (!readingIsImpossible(input.entered, input.lastMileage)) {
    return { blocked: false, warning, message: null, suggestion: null };
  }
  const suggestion = suggestUnitForReading(
    input.entered,
    input.vehicleId,
    input.fleetId,
    input.units ?? []
  );
  const last = input.lastMileage as number;
  return {
    blocked: true,
    warning: null,
    suggestion,
    message: suggestion ? mileageLooksLikeMessage(suggestion.label) : mileageTooFarMessage(last),
  };
}

export interface ReferencePhotoReport {
  id: string;
  completedAt: string;
  odometer?: number;
  photos: ReadonlyArray<{ angle: string; dataUrl?: string }>;
}

/** Newest front photo of this unit whose odometer is close to the reading just entered. */
export function referencePhotoForUnit(
  reports: readonly ReferencePhotoReport[],
  enteredOdometer?: number | null
): { reportId: string; dataUrl: string } | undefined {
  const sorted = [...reports].sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt));
  for (const report of sorted) {
    if (!odometerNearEnough(enteredOdometer, report.odometer)) continue;
    const front = report.photos.find((photo) => photo.angle === "front" && photo.dataUrl);
    if (front?.dataUrl) return { reportId: report.id, dataUrl: front.dataUrl };
  }
  return undefined;
}
