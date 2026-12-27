import { DEFAULT_RAD_CAB_BILLING_URL } from "@/lib/billing-return-url";

/** Server-only Billing sync key. Never send this to the browser. */
export function billingSyncApiKey(): string | null {
  const key = (process.env.SYNC_API_KEY || "").trim();
  return key || null;
}

export function billingSyncConfigured(): boolean {
  return billingSyncApiKey() !== null;
}

export function radCabBillingBaseUrl(): string {
  const raw = (process.env.RAD_CAB_BILLING_URL || DEFAULT_RAD_CAB_BILLING_URL).trim();
  return raw.replace(/\/$/, "") || DEFAULT_RAD_CAB_BILLING_URL;
}

export const BILLING_FETCH_TIMEOUT_MS = 4500;
