import type { CheckoutType } from "./types";
import type { BillingHandoffAction } from "./billing-query";

export type SwitchStep = 1 | 2;

export interface SwitchFlowState {
  action: BillingHandoffAction | undefined;
  switchStep: SwitchStep;
  checkoutType: CheckoutType;
  unit?: string;
}

export function switchBannerText(step: SwitchStep): string {
  if (step === 1) return "Step 1 of 2: Return old unit";
  return "Step 2 of 2: Check out new unit";
}

export function startSwitchFlow(unit?: string): SwitchFlowState {
  return {
    action: "switch",
    switchStep: 1,
    checkoutType: "check_in",
    ...(unit ? { unit } : {}),
  };
}

/**
 * After a check finishes:
 * - switch step 1 (Return) moves to step 2 Check out and stays in FleetCheck
 * - switch step 2 (Check out) is done and may redirect to returnUrl
 * - checkout / checkin redirect immediately
 */
export function advanceSwitchFlow(
  current: {
    action?: BillingHandoffAction;
    switchStep?: SwitchStep;
  },
  completedType: CheckoutType
): {
  done: boolean;
  next?: SwitchFlowState;
  redirectToReturnUrl: boolean;
} {
  if (current.action !== "switch") {
    return { done: true, redirectToReturnUrl: true };
  }
  const step = current.switchStep === 2 ? 2 : 1;
  if (step === 1 && completedType === "check_in") {
    return {
      done: false,
      next: {
        action: "switch",
        switchStep: 2,
        checkoutType: "check_out",
      },
      redirectToReturnUrl: false,
    };
  }
  if (step === 2 && completedType === "check_out") {
    return { done: true, redirectToReturnUrl: true };
  }
  // Stay on the current step if the driver submitted the wrong type.
  return {
    done: false,
    next: {
      action: "switch",
      switchStep: step,
      checkoutType: step === 2 ? "check_out" : "check_in",
    },
    redirectToReturnUrl: false,
  };
}

export function shouldPrefillHandoffUnit(
  action: BillingHandoffAction | undefined,
  switchStep?: SwitchStep
): boolean {
  if (action === "switch") return switchStep !== 2;
  return Boolean(action);
}
