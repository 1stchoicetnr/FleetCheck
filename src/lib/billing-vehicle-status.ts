import type { BillingDriverType } from "./billing-query";

export type BillingServiceStatus =
  | "active"
  | "backup"
  | "maintenance_needed"
  | "out_of_service";

export type BillingTaxPool = "tax_paid_company" | "reseller_lease";

export interface BillingVehicleLive {
  unit_number: string;
  label?: string;
  plate?: string;
  model?: string;
  vin?: string;
  active?: boolean;
  service_status?: BillingServiceStatus | string;
  status_reason?: string | null;
  tax_pool?: BillingTaxPool | string | null;
  last_odometer?: number | null;
  last_checked_at?: string | null;
  checked_out_by?: string | null;
}

export interface VehicleBillingEnrichment {
  billingServiceStatus?: BillingServiceStatus;
  billingStatusReason?: string;
  billingTaxPool?: BillingTaxPool;
  billingLastOdometer?: number;
  billingCheckedOutBy?: string;
  billingLastCheckedAt?: string;
}

export const MAINTENANCE_NEEDED_WARNING = "Last car out — maintenance needed";

export function parseBillingServiceStatus(value: unknown): BillingServiceStatus | undefined {
  if (
    value === "active" ||
    value === "backup" ||
    value === "maintenance_needed" ||
    value === "out_of_service"
  ) {
    return value;
  }
  return undefined;
}

export function parseBillingTaxPool(value: unknown): BillingTaxPool | undefined {
  if (value === "tax_paid_company" || value === "reseller_lease") return value;
  return undefined;
}

export function billingCheckoutBlocked(
  status: BillingServiceStatus | undefined,
  checkType: string | undefined
): boolean {
  return status === "out_of_service" && checkType !== "check_in";
}

export function billingOutOfServiceMessage(reason?: string | null): string {
  const clean = (reason ?? "").trim();
  return clean
    ? `This unit is out of service. ${clean}`
    : "This unit is out of service. See the office.";
}

export function maintenanceNeededMessage(reason?: string | null): string {
  const clean = (reason ?? "").trim();
  return clean ? `${MAINTENANCE_NEEDED_WARNING}. ${clean}` : MAINTENANCE_NEEDED_WARNING;
}

export function hourlyResellerWarning(input: {
  driverType?: BillingDriverType | null;
  taxPool?: BillingTaxPool | string | null;
  recommendedUnits?: readonly string[] | null;
}): string | null {
  if (input.driverType !== "hourly") return null;
  if (parseBillingTaxPool(input.taxPool) !== "reseller_lease") return null;
  const units = (input.recommendedUnits ?? [])
    .map((unit) => String(unit).trim())
    .filter(Boolean);
  const list = units.length ? ` Recommended units: ${units.join(", ")}.` : "";
  return `Hourly drivers should use a tax-paid company unit for WA DOR reseller permit compliance.${list}`;
}

export function matchBillingDriverType(
  driverName: string | undefined,
  driverId: string | undefined,
  drivers: ReadonlyArray<{ id?: string; name?: string; driver_type?: string }>
): BillingDriverType | undefined {
  const id = (driverId ?? "").trim();
  if (id) {
    const byId = drivers.find((driver) => String(driver.id ?? "") === id);
    const typed = parseDriverType(byId?.driver_type);
    if (typed) return typed;
  }
  const name = (driverName ?? "").trim().toLowerCase();
  if (!name) return undefined;
  const byName = drivers.find((driver) => (driver.name ?? "").trim().toLowerCase() === name);
  return parseDriverType(byName?.driver_type);
}

function parseDriverType(value: unknown): BillingDriverType | undefined {
  return value === "lease" || value === "hourly" ? value : undefined;
}
