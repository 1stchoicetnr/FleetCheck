import type { MemberRole } from "./server/member-role";

export type VehicleWriteActor = {
  role: MemberRole | null;
  userId: string | null;
  officePin: boolean;
};

export type VehicleWriteDenial = {
  status: number;
  error: string;
};

/** Manager, Owner, or the legacy Office PIN may add a unit from Admin. */
export function canCreateVehicleAsEditor(actor: VehicleWriteActor): boolean {
  return actor.role === "manager" || actor.role === "owner" || actor.officePin;
}

/**
 * Who may insert a new shared unit. Drivers may still add when the office
 * toggle is on. Office accounts, signed-out visitors, and other roles cannot.
 */
export function newVehicleCreateDenial(
  actor: VehicleWriteActor,
  allowDriverAddVehicles: boolean
): VehicleWriteDenial | null {
  if (canCreateVehicleAsEditor(actor)) return null;
  if (!actor.userId || !actor.role) {
    return { status: 401, error: "Sign in required." };
  }
  switch (actor.role) {
    case "office":
      return { status: 403, error: "Manager access is required." };
    case "driver":
      if (!allowDriverAddVehicles) {
        return { status: 403, error: "Only a manager can add units right now." };
      }
      return null;
    case "manager":
    case "owner":
      return null;
    default: {
      const _exhaustive: never = actor.role;
      return { status: 403, error: `Manager access is required. (${_exhaustive})` };
    }
  }
}
