import { normalizePlate } from "./plate.ts";

/**
 * One driver-facing unit name. Stored numbers stay as they are (05, 8, #9).
 * The screen always says "Unit #5", "Unit #8", or "Unit #9".
 * A non-number such as T1 stays "Unit T1".
 */
export function driverUnitLabel(unitNumber?: string | null): string {
  const raw = (unitNumber ?? "").trim().replace(/^unit\s+/i, "").replace(/^#\s*/, "");
  if (!raw) return "Unknown unit";
  const digits = /^0*(\d+)$/.exec(raw);
  if (digits) return `Unit #${digits[1] || "0"}`;
  return `Unit ${raw}`;
}

/** Unit label plus the plate when the plate is a different string. */
export function driverUnitWithPlate(unitNumber?: string | null, plate?: string | null): string {
  const unit = driverUnitLabel(unitNumber);
  const shown = plate?.trim();
  if (!shown) return unit;
  const raw = (unitNumber ?? "").trim();
  if (raw && normalizePlate(raw) === normalizePlate(shown)) return unit;
  if (unit === "Unknown unit") return shown;
  return `${unit} · ${shown}`;
}

/** Confirm step after the driver picks a unit and before photos. */
export function unitConfirmPrompt(vehicle: {
  year?: string | number | null;
  make?: string | null;
  model?: string | null;
  unitNumber?: string | null;
  plate?: string | null;
}): string {
  const car = [vehicle.year, vehicle.make, vehicle.model]
    .map((part) => (part == null ? "" : String(part).trim()))
    .filter(Boolean)
    .join(" ");
  const plate = vehicle.plate?.trim();
  const parts = [car, driverUnitLabel(vehicle.unitNumber), plate ? `plate ${plate}` : ""].filter(Boolean);
  return `You picked: ${parts.join(" · ")}. Is this the car in front of you?`;
}
