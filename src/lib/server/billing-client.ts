import {
  parseBillingServiceStatus,
  parseBillingTaxPool,
  type BillingVehicleLive,
} from "@/lib/billing-vehicle-status";
import type { BillingDriverType } from "@/lib/billing-query";
import {
  emptyBillingSyncResult,
  type BillingSyncPushResult,
  type BillingSyncRecord,
} from "@/lib/billing-sync-map";
import {
  BILLING_FETCH_TIMEOUT_MS,
  billingSyncApiKey,
  radCabBillingBaseUrl,
} from "./billing-config";

export interface BillingDriverLive {
  id: string;
  name: string;
  driver_type: BillingDriverType;
}

export interface BillingVehiclesPull {
  vehicles: BillingVehicleLive[];
  hourly_recommended_units: string[];
}

async function billingFetch(path: string, init?: RequestInit): Promise<Response | null> {
  const key = billingSyncApiKey();
  if (!key) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BILLING_FETCH_TIMEOUT_MS);
  try {
    return await fetch(`${radCabBillingBaseUrl()}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        ...(init?.headers || {}),
      },
      cache: "no-store",
    });
  } catch (err) {
    const message = err instanceof Error ? err.message.replace(/Bearer\s+\S+/gi, "").slice(0, 160) : "fetch";
    console.log(`[billing-sync] path=${path} result=fetch-failed error=${message}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function parseVehicle(value: unknown): BillingVehicleLive | null {
  const row = asRecord(value);
  if (!row) return null;
  const unit = row.unit_number;
  if (typeof unit !== "string" && typeof unit !== "number") return null;
  return {
    unit_number: String(unit),
    label: typeof row.label === "string" ? row.label : undefined,
    plate: typeof row.plate === "string" ? row.plate : undefined,
    model: typeof row.model === "string" ? row.model : undefined,
    vin: typeof row.vin === "string" ? row.vin : undefined,
    active: typeof row.active === "boolean" ? row.active : undefined,
    service_status: parseBillingServiceStatus(row.service_status) ?? undefined,
    status_reason: typeof row.status_reason === "string" ? row.status_reason : null,
    tax_pool: parseBillingTaxPool(row.tax_pool) ?? null,
    last_odometer: typeof row.last_odometer === "number" ? row.last_odometer : null,
    last_checked_at: typeof row.last_checked_at === "string" ? row.last_checked_at : null,
    checked_out_by: typeof row.checked_out_by === "string" ? row.checked_out_by : null,
  };
}

export async function pullBillingVehicles(): Promise<BillingVehiclesPull | null> {
  const res = await billingFetch("/api/fleetcheck/vehicles");
  if (!res) return null;
  if (!res.ok) {
    console.log(`[billing-sync] path=/api/fleetcheck/vehicles result=http-${res.status}`);
    return null;
  }
  const data = asRecord(await res.json().catch(() => null));
  if (!data) return null;
  const vehicles = Array.isArray(data.vehicles)
    ? data.vehicles.map(parseVehicle).filter((row): row is BillingVehicleLive => Boolean(row))
    : [];
  const hourly = Array.isArray(data.hourly_recommended_units)
    ? data.hourly_recommended_units.map((unit) => String(unit)).filter(Boolean)
    : [];
  return { vehicles, hourly_recommended_units: hourly };
}

export async function pullBillingDrivers(): Promise<BillingDriverLive[] | null> {
  const res = await billingFetch("/api/fleetcheck/drivers");
  if (!res) return null;
  if (!res.ok) {
    console.log(`[billing-sync] path=/api/fleetcheck/drivers result=http-${res.status}`);
    return null;
  }
  const data = asRecord(await res.json().catch(() => null));
  if (!data || !Array.isArray(data.drivers)) return null;
  return data.drivers
    .map((item) => {
      const row = asRecord(item);
      if (!row) return null;
      const id = row.id == null ? "" : String(row.id).trim();
      const name = typeof row.name === "string" ? row.name.trim() : "";
      const driver_type = row.driver_type === "hourly" || row.driver_type === "lease" ? row.driver_type : null;
      if (!id || !name || !driver_type) return null;
      return { id, name, driver_type };
    })
    .filter((row): row is BillingDriverLive => Boolean(row));
}

function parsePushResult(value: unknown): BillingSyncPushResult {
  const row = asRecord(value) ?? {};
  return {
    inserted: Number(row.inserted) || 0,
    updated: Number(row.updated) || 0,
    skipped: Number(row.skipped) || 0,
    unmatched_drivers: Array.isArray(row.unmatched_drivers)
      ? row.unmatched_drivers.map((item) => String(item))
      : [],
    errors: Array.isArray(row.errors) ? row.errors.map((item) => String(item)) : [],
  };
}

export async function pushBillingRecords(records: BillingSyncRecord[]): Promise<BillingSyncPushResult> {
  if (!billingSyncApiKey()) {
    return { ...emptyBillingSyncResult(), skipped: records.length };
  }
  if (records.length === 0) return emptyBillingSyncResult();
  const res = await billingFetch("/api/sync/fleetcheck", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ records }),
  });
  if (!res) {
    return { ...emptyBillingSyncResult(), errors: ["Rad Cab Billing did not respond."] };
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.log(`[billing-sync] path=/api/sync/fleetcheck result=http-${res.status}`);
    return {
      ...emptyBillingSyncResult(),
      errors: [`Rad Cab Billing returned HTTP ${res.status}.`],
    };
  }
  return parsePushResult(body);
}
