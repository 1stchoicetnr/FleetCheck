import { DEFAULT_RAD_CAB_BILLING_URL, validateBillingReturnUrl } from "./billing-return-url";

export type HandoffErrorReason =
  | "missing_key"
  | "missing"
  | "malformed"
  | "bad_signature"
  | "expired"
  | "invalid_payload"
  | "invalid_return_url";

export const HANDOFF_ERROR_PARAM = "handoffError";

export const HANDOFF_ERROR_MESSAGE =
  "This Driver Portal link expired or is invalid. Go back to the Driver Portal and try again.";

const HANDOFF_ERROR_REASONS = new Set<HandoffErrorReason>([
  "missing_key",
  "missing",
  "malformed",
  "bad_signature",
  "expired",
  "invalid_payload",
  "invalid_return_url",
]);

export function parseHandoffErrorReason(value: unknown): HandoffErrorReason | null {
  if (typeof value !== "string") return null;
  const reason = value.trim() as HandoffErrorReason;
  return HANDOFF_ERROR_REASONS.has(reason) ? reason : null;
}

/** Checkout path that shows the Driver Portal error instead of a silent login wall. */
export function billingHandoffErrorPath(
  reason: HandoffErrorReason,
  returnUrl?: unknown
): string {
  const params = new URLSearchParams();
  params.set(HANDOFF_ERROR_PARAM, reason);
  const safe = validateBillingReturnUrl(returnUrl);
  if (safe) params.set("returnUrl", safe);
  return `/checkout?${params.toString()}`;
}

export function handoffErrorReturnHref(returnUrl?: unknown): string {
  return validateBillingReturnUrl(returnUrl) ?? `${DEFAULT_RAD_CAB_BILLING_URL}/`;
}

export function shouldShowHandoffError(
  search: URLSearchParams | { get(name: string): string | null }
): boolean {
  return parseHandoffErrorReason(search.get(HANDOFF_ERROR_PARAM)) !== null;
}
