import { formatCheckoutTime } from "./checkout-slack";
import type { CheckoutType } from "./types";

/** Latest unarchived Inspekt report for one unit. */
export interface LatestUnitReport {
  vehicleId: string;
  type: CheckoutType;
  driverName: string;
  completedAt: string;
  createdAt?: string;
}

export interface CurrentlyOutVehicle {
  id: string;
  currentlyOut?: boolean;
  checkedOutBy?: string;
  checkedOutAt?: string;
  billingCheckedOutBy?: string;
  billingLastCheckedAt?: string;
}

export interface CurrentlyOutStatus {
  currentlyOut: boolean;
  checkedOutBy?: string;
  checkedOutAt?: string;
}

function cleanName(value?: string | null): string | undefined {
  const name = (value ?? "").trim();
  return name || undefined;
}

function cleanTime(value?: string | null): string | undefined {
  const time = (value ?? "").trim();
  return time || undefined;
}

/**
 * A unit is out when Inspekt's latest unarchived report is a check-out.
 * A later return puts it back in. Billing `checked_out_by` fills in only when
 * Inspekt has no report for that unit.
 */
export function currentlyOutStatus(
  latest: LatestUnitReport | undefined,
  billing?: { checkedOutBy?: string | null; lastCheckedAt?: string | null }
): CurrentlyOutStatus {
  if (latest?.type === "check_out") {
    return {
      currentlyOut: true,
      checkedOutBy: cleanName(latest.driverName) || cleanName(billing?.checkedOutBy),
      checkedOutAt: cleanTime(latest.completedAt) || cleanTime(latest.createdAt),
    };
  }
  if (latest?.type === "check_in") {
    return { currentlyOut: false };
  }
  const billingDriver = cleanName(billing?.checkedOutBy);
  if (billingDriver) {
    return {
      currentlyOut: true,
      checkedOutBy: billingDriver,
      checkedOutAt: cleanTime(billing?.lastCheckedAt),
    };
  }
  return { currentlyOut: false };
}

export function latestReportsByVehicle(
  reports: Array<{
    vehicleId: string;
    type: CheckoutType;
    driverName: string;
    completedAt: string;
    createdAt?: string;
    archivedAt?: string | null;
  }>
): Map<string, LatestUnitReport> {
  const latest = new Map<string, LatestUnitReport>();
  const sorted = [...reports].sort((a, b) => {
    const byCompleted = Date.parse(b.completedAt) - Date.parse(a.completedAt);
    if (byCompleted) return byCompleted;
    return Date.parse(b.createdAt ?? "") - Date.parse(a.createdAt ?? "");
  });
  for (const report of sorted) {
    if (report.archivedAt) continue;
    if (latest.has(report.vehicleId)) continue;
    latest.set(report.vehicleId, {
      vehicleId: report.vehicleId,
      type: report.type,
      driverName: report.driverName,
      completedAt: report.completedAt,
      createdAt: report.createdAt,
    });
  }
  return latest;
}

export function applyCurrentlyOutToVehicles<T extends CurrentlyOutVehicle>(
  vehicles: T[],
  latestByVehicle: Map<string, LatestUnitReport>
): T[] {
  return vehicles.map((vehicle) => {
    const status = currentlyOutStatus(latestByVehicle.get(vehicle.id), {
      checkedOutBy: vehicle.billingCheckedOutBy,
      lastCheckedAt: vehicle.billingLastCheckedAt,
    });
    return {
      ...vehicle,
      currentlyOut: status.currentlyOut,
      ...(status.checkedOutBy ? { checkedOutBy: status.checkedOutBy } : { checkedOutBy: undefined }),
      ...(status.checkedOutAt ? { checkedOutAt: status.checkedOutAt } : { checkedOutAt: undefined }),
    };
  });
}

export function currentlyOutLine(vehicle: CurrentlyOutVehicle): string | undefined {
  if (!vehicle.currentlyOut) return undefined;
  const who = cleanName(vehicle.checkedOutBy) || "Unknown driver";
  const when = cleanTime(vehicle.checkedOutAt);
  return when ? `Out with ${who} · ${formatCheckoutTime(when)}` : `Out with ${who}`;
}

export function vehiclesForReturnList<T extends CurrentlyOutVehicle>(
  vehicles: T[],
  showAll: boolean
): T[] {
  if (showAll) return vehicles;
  return vehicles.filter((vehicle) => vehicle.currentlyOut);
}

export function returnListHasCurrentlyOutFlags(vehicles: CurrentlyOutVehicle[]): boolean {
  return vehicles.length === 0 || vehicles.every((vehicle) => typeof vehicle.currentlyOut === "boolean");
}
