/** Production Rad Cab Billing origin. Query-param and token returnUrl values must stay on this host. */
export const RAD_CAB_BILLING_ORIGIN = "https://rad-cab-billing.vercel.app";

export const DEFAULT_RAD_CAB_BILLING_URL = RAD_CAB_BILLING_ORIGIN;

/**
 * Allow only https URLs on the Rad Cab Billing origin.
 * Rejects other hosts, http, javascript:, and protocol-relative URLs.
 */
export function validateBillingReturnUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.origin !== RAD_CAB_BILLING_ORIGIN) return null;
  return url.toString();
}

export function isBillingReturnUrl(value: unknown): boolean {
  return validateBillingReturnUrl(value) !== null;
}
