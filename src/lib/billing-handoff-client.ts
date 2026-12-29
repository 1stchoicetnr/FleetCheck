import {
  hasBillingHandoffState,
  parseBillingHandoffQuery,
  type BillingHandoffState,
} from "./billing-query";
import { validateBillingReturnUrl } from "./billing-return-url";

const STORAGE_KEY = "fleetcheck-billing-handoff";

export function readStoredBillingHandoff(): BillingHandoffState {
  if (typeof window === "undefined") return {};
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as BillingHandoffState;
    const returnUrl = validateBillingReturnUrl(parsed.returnUrl) ?? undefined;
    return { ...parsed, ...(returnUrl ? { returnUrl } : { returnUrl: undefined }) };
  } catch {
    return {};
  }
}

export function writeStoredBillingHandoff(state: BillingHandoffState): void {
  if (typeof window === "undefined") return;
  if (!hasBillingHandoffState(state)) {
    sessionStorage.removeItem(STORAGE_KEY);
    return;
  }
  const returnUrl = validateBillingReturnUrl(state.returnUrl) ?? undefined;
  sessionStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ ...state, ...(returnUrl ? { returnUrl } : { returnUrl: undefined }) })
  );
}

export function mergeBillingHandoffState(
  ...parts: Array<BillingHandoffState | null | undefined>
): BillingHandoffState {
  const merged: BillingHandoffState = {};
  for (const part of parts) {
    if (!part) continue;
    if (part.driverId) merged.driverId = part.driverId;
    if (part.driverName) merged.driverName = part.driverName;
    if (part.driverType) merged.driverType = part.driverType;
    if (part.action) merged.action = part.action;
    if (part.unit) merged.unit = part.unit;
    const returnUrl = validateBillingReturnUrl(part.returnUrl);
    if (returnUrl) merged.returnUrl = returnUrl;
    if (part.switchStep === 1 || part.switchStep === 2) merged.switchStep = part.switchStep;
  }
  if (merged.action === "switch" && !merged.switchStep) merged.switchStep = 1;
  return merged;
}

export function handoffStateFromSearch(search: string): BillingHandoffState {
  return parseBillingHandoffQuery(new URLSearchParams(search.startsWith("?") ? search.slice(1) : search));
}

/** Clear the in-tab handoff copy and the HttpOnly cookie after submit or logout. */
export async function completeBillingHandoff(): Promise<void> {
  writeStoredBillingHandoff({});
  if (typeof window === "undefined") return;
  await fetch("/api/billing-handoff/complete", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
  }).catch(() => undefined);
}
