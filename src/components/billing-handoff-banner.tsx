"use client";

import { switchBannerText, type SwitchStep } from "@/lib/billing-switch";
import type { BillingHandoffAction } from "@/lib/billing-query";

export function BillingHandoffBanner({
  action,
  switchStep,
  driverName,
}: {
  action?: BillingHandoffAction;
  switchStep?: SwitchStep;
  driverName?: string;
}) {
  if (!action && !driverName) return null;
  const title =
    action === "switch"
      ? switchBannerText(switchStep === 2 ? 2 : 1)
      : action === "checkin"
        ? "Return from Driver Portal"
        : action === "checkout"
          ? "Check out from Driver Portal"
          : "Driver Portal handoff";
  return (
    <div
      role="status"
      className="rounded-xl border-2 border-sky-400 bg-sky-50 px-4 py-3 text-sm text-sky-950"
    >
      <p className="font-bold">{title}</p>
      {driverName ? <p className="mt-1">Driver: {driverName}</p> : null}
      {action === "switch" ? (
        <p className="mt-1 text-sky-900">
          {switchStep === 2
            ? "Return is done. Check out the new unit, then you will go back to the Driver Portal."
            : "Return the old unit first. After that you will check out the new unit."}
        </p>
      ) : null}
    </div>
  );
}
