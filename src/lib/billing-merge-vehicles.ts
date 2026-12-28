import { billingUnitsMatch } from "./billing-unit";
import {
  parseBillingServiceStatus,
  parseBillingTaxPool,
  type BillingVehicleLive,
  type VehicleBillingEnrichment,
} from "./billing-vehicle-status";
import type { VehicleOutOfService } from "./out-of-service";

export type MergeableVehicle = {
  unitNumber: string;
  plate?: string;
  model?: string;
  lastMileage?: number;
  outOfService?: VehicleOutOfService;
} & VehicleBillingEnrichment;

function findLive(
  unitNumber: string,
  live: readonly BillingVehicleLive[]
): BillingVehicleLive | undefined {
  return live.find((row) => billingUnitsMatch(unitNumber, row.unit_number));
}

/** Overlay live Billing status onto FleetCheck's Rad Cab vehicle list. */
export function mergeBillingVehicles<T extends MergeableVehicle>(
  vehicles: T[],
  live: readonly BillingVehicleLive[] | null | undefined
): T[] {
  if (!live?.length) return vehicles;
  return vehicles.map((vehicle) => {
    const match = findLive(vehicle.unitNumber, live);
    if (!match) return vehicle;
    const status = parseBillingServiceStatus(match.service_status);
    const reason = (match.status_reason ?? "").trim();
    const taxPool = parseBillingTaxPool(match.tax_pool);
    const next: T = {
      ...vehicle,
      ...(status ? { billingServiceStatus: status } : {}),
      ...(reason ? { billingStatusReason: reason } : {}),
      ...(taxPool ? { billingTaxPool: taxPool } : {}),
      ...(typeof match.last_odometer === "number"
        ? { billingLastOdometer: match.last_odometer }
        : {}),
      ...(match.checked_out_by ? { billingCheckedOutBy: match.checked_out_by } : {}),
      ...(match.last_checked_at ? { billingLastCheckedAt: match.last_checked_at } : {}),
    };
    if (!next.lastMileage && typeof match.last_odometer === "number") {
      next.lastMileage = match.last_odometer;
    }
    if (!next.plate && match.plate) next.plate = match.plate;
    if (!next.model && match.model) next.model = match.model;
    if (status === "out_of_service" && !next.outOfService) {
      next.outOfService = {
        since: match.last_checked_at || new Date().toISOString(),
        by: "Rad Cab Billing",
        ...(reason ? { reason } : {}),
      };
    }
    return next;
  });
}
