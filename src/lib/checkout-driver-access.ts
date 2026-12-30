import { reportBelongsToDriver } from "./checkout-access";

export const DRIVER_OWN_CHECK_ONLY = "You can only change your own check.";
export const DRIVER_SENT_CHECK_LOCKED = "This check was already sent. It cannot be changed.";
export const DRIVER_UNSENT_ONLY = "Only an unsent check can be changed.";

export interface DriverCheckActor {
  userId?: string | null;
  name?: string | null;
}

export interface DriverCheckTarget {
  driverUserId?: string | null;
  driverName?: string | null;
  sentAt?: string | null;
  archivedAt?: string | null;
}

export type DriverCheckDecision =
  | { ok: true }
  | { ok: false; status: 403 | 409; error: string };

function ownsCheck(report: DriverCheckTarget, actor: DriverCheckActor): boolean {
  return reportBelongsToDriver(report, actor);
}

/** Owning driver may read their own check, including one Office archived. */
export function driverMayReadOwnCheck(
  report: DriverCheckTarget,
  actor: DriverCheckActor
): DriverCheckDecision {
  if (!ownsCheck(report, actor)) {
    return { ok: false, status: 403, error: DRIVER_OWN_CHECK_ONLY };
  }
  return { ok: true };
}

/** Owning driver may correct only their own unsent check. */
export function driverMayCorrectUnsentCheck(
  report: DriverCheckTarget,
  actor: DriverCheckActor
): DriverCheckDecision {
  if (!ownsCheck(report, actor)) {
    return { ok: false, status: 403, error: DRIVER_OWN_CHECK_ONLY };
  }
  if (report.sentAt) {
    return { ok: false, status: 409, error: DRIVER_SENT_CHECK_LOCKED };
  }
  if (report.archivedAt) {
    return { ok: false, status: 409, error: DRIVER_UNSENT_ONLY };
  }
  return { ok: true };
}

/** Owning driver may discard only their own unsent check. */
export function driverMayDiscardUnsentCheck(
  report: DriverCheckTarget,
  actor: DriverCheckActor
): DriverCheckDecision {
  if (!ownsCheck(report, actor)) {
    return { ok: false, status: 403, error: DRIVER_OWN_CHECK_ONLY };
  }
  if (report.sentAt) {
    return { ok: false, status: 409, error: DRIVER_SENT_CHECK_LOCKED };
  }
  return { ok: true };
}
