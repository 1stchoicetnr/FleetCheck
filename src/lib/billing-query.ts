import type { CheckoutType } from "./types";
import { validateBillingReturnUrl } from "./billing-return-url";

export type BillingDriverType = "lease" | "hourly";
export type BillingHandoffAction = "checkout" | "checkin" | "switch";

export interface BillingHandoffState {
  driverId?: string;
  driverName?: string;
  driverType?: BillingDriverType;
  action?: BillingHandoffAction;
  unit?: string;
  returnUrl?: string;
  switchStep?: 1 | 2;
}

const ACTIONS = new Set<BillingHandoffAction>(["checkout", "checkin", "switch"]);
const DRIVER_TYPES = new Set<BillingDriverType>(["lease", "hourly"]);

export function parseBillingDriverType(value: unknown): BillingDriverType | undefined {
  if (typeof value !== "string") return undefined;
  const next = value.trim().toLowerCase();
  return DRIVER_TYPES.has(next as BillingDriverType) ? (next as BillingDriverType) : undefined;
}

export function parseBillingAction(value: unknown): BillingHandoffAction | undefined {
  if (typeof value !== "string") return undefined;
  const next = value.trim().toLowerCase();
  return ACTIONS.has(next as BillingHandoffAction) ? (next as BillingHandoffAction) : undefined;
}

/** Map a Billing handoff action onto FleetCheck's stored check type. Switch starts as Return. */
export function checkoutTypeForBillingAction(
  action: BillingHandoffAction | undefined,
  switchStep?: 1 | 2
): CheckoutType | undefined {
  if (action === "checkout") return "check_out";
  if (action === "checkin") return "check_in";
  if (action === "switch") return switchStep === 2 ? "check_out" : "check_in";
  return undefined;
}

function firstParam(
  params: URLSearchParams | Record<string, string | string[] | undefined>,
  keys: string[]
): string | undefined {
  for (const key of keys) {
    if (params instanceof URLSearchParams) {
      const value = params.get(key);
      if (value && value.trim()) return value.trim();
      continue;
    }
    const raw = params[key];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

/** Safe, non-secret handoff fields from the URL. Never reads `token`. */
export function parseBillingHandoffQuery(
  params: URLSearchParams | Record<string, string | string[] | undefined>
): BillingHandoffState {
  const driverName = firstParam(params, ["driverName", "driver"]);
  const driverId = firstParam(params, ["driverId"]);
  const driverType = parseBillingDriverType(firstParam(params, ["driverType"]));
  const action = parseBillingAction(firstParam(params, ["action"]));
  const unit = firstParam(params, ["unit"]);
  const returnUrl = validateBillingReturnUrl(firstParam(params, ["returnUrl"])) ?? undefined;
  const stepRaw = firstParam(params, ["switchStep", "step"]);
  const switchStep = action === "switch" ? (stepRaw === "2" ? 2 : 1) : undefined;
  return {
    ...(driverId ? { driverId } : {}),
    ...(driverName ? { driverName } : {}),
    ...(driverType ? { driverType } : {}),
    ...(action ? { action } : {}),
    ...(unit ? { unit } : {}),
    ...(returnUrl ? { returnUrl } : {}),
    ...(switchStep ? { switchStep } : {}),
  };
}

export function billingHandoffQueryString(state: BillingHandoffState): string {
  const params = new URLSearchParams();
  if (state.driverName) params.set("driver", state.driverName);
  if (state.driverId) params.set("driverId", state.driverId);
  if (state.driverType) params.set("driverType", state.driverType);
  if (state.action) params.set("action", state.action);
  if (state.unit) params.set("unit", state.unit);
  if (state.returnUrl) {
    const safe = validateBillingReturnUrl(state.returnUrl);
    if (safe) params.set("returnUrl", safe);
  }
  if (state.action === "switch") params.set("switchStep", String(state.switchStep === 2 ? 2 : 1));
  return params.toString();
}

export function billingHandoffCheckoutPath(state: BillingHandoffState): string {
  const qs = billingHandoffQueryString(state);
  return qs ? `/checkout?${qs}` : "/checkout";
}

export function hasBillingHandoffState(state: BillingHandoffState): boolean {
  return Boolean(
    state.driverId ||
      state.driverName ||
      state.driverType ||
      state.action ||
      state.unit ||
      state.returnUrl
  );
}
