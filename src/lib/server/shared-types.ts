import type { VehicleOutOfService } from "../out-of-service";
import type { CheckoutInspectionForm, Powertrain } from "@/lib/inspection-form";
import {
  CheckoutReport,
  CheckoutReviewStatus,
  CheckoutType,
  Company,
  PhotoAngle,
  VehicleKnownIssue,
  VehiclePhoto,
} from "@/lib/types";
import type { FleetSettings } from "@/lib/fleet-settings";
import type { UserRole } from "@/lib/types";
import type { StoredFeedback } from "@/lib/feedback";
import type { RepairDigestItem } from "@/lib/repair-digest";

export interface SharedFleet {
  id: string;
  name: string;
  type: string;
  companyId: string;
  archivedAt?: string;
  createdAt: string;
}

export interface SharedVehicle {
  id: string;
  companyId: string;
  fleetId?: string;
  unitNumber: string;
  plate: string;
  make: string;
  model: string;
  year: number;
  lastMileage?: number;
  /** ISO timestamp when Office archived the unit. Absent = active. */
  archivedAt?: string;
  /** Explicit powertrain. If omitted, inferred from make/model. */
  powertrain?: Powertrain;
  lastOilChangeMileage?: number;
  knownIssue?: VehicleKnownIssue;
  /** Office set this unit Out of Service. Absent = in service. */
  outOfService?: VehicleOutOfService;
  billingServiceStatus?: "active" | "backup" | "maintenance_needed" | "out_of_service";
  billingStatusReason?: string;
  billingTaxPool?: "tax_paid_company" | "reseller_lease";
  billingLastOdometer?: number;
  billingCheckedOutBy?: string;
  billingLastCheckedAt?: string;
  currentlyOut?: boolean;
  checkedOutBy?: string;
  checkedOutAt?: string;
  createdAt: string;
}

export interface ListVehiclesOptions {
  includeArchived?: boolean;
}

export interface CheckoutReportInput {
  companyId: string;
  vehicleId: string;
  unitNumber: string;
  plate?: string;
  year: number;
  make: string;
  model: string;
  odometer: number;
  driverName: string;
  /** Taken from the session. A client-sent value is ignored. */
  driverUserId?: string;
  dispatcherName: string;
  type: CheckoutType;
  inspectionForm?: CheckoutInspectionForm;
  signatureDataUrl?: string;
  signedAt?: string;
  /** Stable client key. A replay returns the original report and does not notify again. */
  idempotencyKey?: string;
  /** When the driver did the check, if it sat on the phone first. Defaults to now. */
  completedAt?: string;
}

export interface UpsertVehicleInput {
  companyId: string;
  fleetId?: string;
  unitNumber?: string;
  plate: string;
  make: string;
  model: string;
  year: number;
  powertrain?: Powertrain;
}

export interface CheckoutReviewInput {
  reviewStatus: CheckoutReviewStatus;
  reviewNotes?: string;
  newDamageNotes?: string;
  retakeAngles?: PhotoAngle[];
  reviewedBy: string;
}

export interface SharedOfficeAlert {
  id: string;
  type:
    | "damage_reported"
    | "status_needs_work"
    | "status_out_of_service"
    | "repeat_problem"
    | "photo_check"
    | "wrong_unit";
  message: string;
  vehicleId: string;
  vehiclePlate: string;
  actorName: string;
  reportId?: string;
  createdAt: string;
  read: boolean;
  /** Org-wide read: when and by whom it was marked read. Old records have neither. */
  readAt?: string;
  readBy?: string;
  archivedAt?: string;
}

export interface SharedAppUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
}

export interface SharedStore {
  companies: Company[];
  fleets?: SharedFleet[];
  vehicles: SharedVehicle[];
  reports: CheckoutReport[];
  alerts?: SharedOfficeAlert[];
  /** Local dev only: known damage per unit id. */
  knownDamage?: Record<string, unknown[]>;
  users?: SharedAppUser[];
  settings?: FleetSettings;
  companySettings?: unknown;
  feedback?: StoredFeedback[];
  /** Set after the one-time rollout archive. A second boot does not archive again. */
  rolloutSlateAt?: string;
  /** Rad Cab damage waiting for the 1 PM Pacific digest. Local dev only. */
  repairDigest?: RepairDigestItem[];
}

export type { FleetSettings, CheckoutReport, Company, VehiclePhoto };
