import type { BillingHandoffState } from "./billing-query";
import { mergeBillingHandoffState } from "./billing-handoff-client";
import { validateBillingReturnUrl } from "./billing-return-url";

/** Prefer a stored returnUrl, then recover a validated cookie returnUrl. */
export function recoverBillingHandoffState(
  stored: BillingHandoffState | null | undefined,
  cookieState: BillingHandoffState | null | undefined
): BillingHandoffState {
  return mergeBillingHandoffState(cookieState, stored);
}

export function recoveredHandoffReturnUrl(
  stored: BillingHandoffState | null | undefined,
  cookieState: BillingHandoffState | null | undefined
): string | null {
  return validateBillingReturnUrl(recoverBillingHandoffState(stored, cookieState).returnUrl);
}

/**
 * After a finished handoff check, send the driver back immediately.
 * Non-Billing origins are dropped so a tampered returnUrl cannot leave the portal.
 */
export function billingHandoffSubmitRedirect(
  returnUrl: unknown,
  redirectToReturnUrl: boolean
): string | null {
  if (!redirectToReturnUrl) return null;
  return validateBillingReturnUrl(returnUrl);
}
