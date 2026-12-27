import { unitNumbersMatch } from "./rad-cab-known-seed";

/** Plain unit number without "Unit", "#", or leading zeros. `"Unit 02"` → `"2"`. */
export function normalizeBillingUnitNumber(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  const stripped = raw
    .replace(/^unit\s+/i, "")
    .replace(/^#\s*/, "")
    .trim();
  const digits = /^0*(\d+)\b/.exec(stripped);
  if (digits?.[1]) return digits[1];
  return stripped.replace(/^0+(?=\d)/, "");
}

export function billingUnitsMatch(stored: string, wanted: string): boolean {
  if (unitNumbersMatch(stored, wanted)) return true;
  const a = normalizeBillingUnitNumber(stored);
  const b = normalizeBillingUnitNumber(wanted);
  return Boolean(a) && a === b;
}

export function findVehicleByBillingUnit<T extends { unitNumber: string }>(
  vehicles: readonly T[],
  unit: string | null | undefined
): T | undefined {
  const wanted = (unit ?? "").trim();
  if (!wanted) return undefined;
  return vehicles.find((vehicle) => billingUnitsMatch(vehicle.unitNumber, wanted));
}
