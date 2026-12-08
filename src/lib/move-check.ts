import { cleanCaptureNote, type CaptureNote } from "./capture-note.ts";
import { driverUnitLabel } from "./driver-unit.ts";
import type { CheckoutInspectionForm } from "./inspection-form.ts";

/**
 * Office, Manager, or Owner move one checkout onto the unit it was actually
 * about. Drivers cannot. A check cannot cross fleets.
 */

export const MOVE_ROLE_ERROR = "Office, Manager, or Owner access is required.";

const MOVE_ROLES = new Set(["office", "manager", "owner"]);

export interface UnitMoveEntry {
  at: string;
  by: string;
  byUserId?: string;
  fromVehicleId: string;
  fromUnitNumber: string;
  toVehicleId: string;
  toUnitNumber: string;
  note?: string;
}

export interface MoveScope {
  /** null means every fleet (owner, or the office PIN). */
  assignedFleetIds: string[] | null;
  assignedCompanyIds: string[] | null;
}

export interface MoveDecisionInput extends MoveScope {
  role: string | null;
  sourceFound: boolean;
  targetFound: boolean;
  sameVehicle: boolean;
  targetArchived: boolean;
  sourceFleetId: string | null;
  targetFleetId: string | null;
  sourceCompanyId: string;
  targetCompanyId: string;
}

export type MoveDecision = { ok: true } | { ok: false; status: 400 | 403 | 404; error: string };

export interface MoveUnitSource {
  id: string;
  unitNumber: string;
  plate: string;
  year: number;
  make: string;
  model: string;
  lastMileage?: number | null;
  archivedAt?: string | null;
}

export interface RankedMoveUnit {
  id: string;
  unitNumber: string;
  label: string;
  plate: string;
  year: number;
  make: string;
  model: string;
  lastMileage: number | null;
  /** Miles between this check and the unit's last odometer. Null when the unit has none. */
  gap: number | null;
  suggested: boolean;
}

export function vehicleInMoveScope(
  vehicle: { fleetId?: string | null; companyId: string },
  scope: MoveScope
): boolean {
  if (scope.assignedFleetIds === null) return true;
  const fleetId = vehicle.fleetId?.trim() || "";
  if (fleetId) return scope.assignedFleetIds.includes(fleetId);
  return (scope.assignedCompanyIds ?? []).includes(vehicle.companyId);
}

/** Same fleet. Two units with no fleet id may share a company. Different fleets never match. */
export function unitsShareFleet(
  source: { fleetId?: string | null; companyId: string },
  target: { fleetId?: string | null; companyId: string }
): boolean {
  if (source.companyId !== target.companyId) return false;
  const sourceFleet = source.fleetId?.trim() || "";
  const targetFleet = target.fleetId?.trim() || "";
  if (sourceFleet && targetFleet) return sourceFleet === targetFleet;
  return !sourceFleet && !targetFleet;
}

/** The check page may open the picker when this person can move the check's current unit. */
export function mayOpenMove(
  input: {
    role: string | null;
    sourceFound: boolean;
    sourceFleetId: string | null;
    sourceCompanyId: string;
  } & MoveScope
): MoveDecision {
  return decideMove({
    role: input.role,
    assignedFleetIds: input.assignedFleetIds,
    assignedCompanyIds: input.assignedCompanyIds,
    sourceFound: input.sourceFound,
    targetFound: input.sourceFound,
    sameVehicle: false,
    targetArchived: false,
    sourceFleetId: input.sourceFleetId,
    targetFleetId: input.sourceFleetId,
    sourceCompanyId: input.sourceCompanyId,
    targetCompanyId: input.sourceCompanyId,
  });
}

export function decideMove(input: MoveDecisionInput): MoveDecision {
  if (!input.role || !MOVE_ROLES.has(input.role)) {
    return { ok: false, status: 403, error: MOVE_ROLE_ERROR };
  }
  if (!input.sourceFound || !input.targetFound) {
    return { ok: false, status: 404, error: "Not found" };
  }
  if (input.sameVehicle) {
    return { ok: false, status: 400, error: "This check is already on that unit." };
  }
  if (input.targetArchived) {
    return { ok: false, status: 400, error: "That unit is archived." };
  }
  const scope = {
    assignedFleetIds: input.assignedFleetIds,
    assignedCompanyIds: input.assignedCompanyIds,
  };
  if (
    !vehicleInMoveScope(
      { fleetId: input.sourceFleetId, companyId: input.sourceCompanyId },
      scope
    ) ||
    !vehicleInMoveScope(
      { fleetId: input.targetFleetId, companyId: input.targetCompanyId },
      scope
    )
  ) {
    return { ok: false, status: 404, error: "Not found" };
  }
  if (
    !unitsShareFleet(
      { fleetId: input.sourceFleetId, companyId: input.sourceCompanyId },
      { fleetId: input.targetFleetId, companyId: input.targetCompanyId }
    )
  ) {
    return { ok: false, status: 403, error: "That unit is in another fleet." };
  }
  return { ok: true };
}

export function moveConfirmText(fromUnitNumber: string, toUnitNumber: string): string {
  return `Move this check from ${driverUnitLabel(fromUnitNumber)} to ${driverUnitLabel(toUnitNumber)}?`;
}

export function mileageGapLabel(gap: number | null): string {
  if (gap == null) return "No odometer on file";
  if (gap === 0) return "Same mileage";
  return `${gap.toLocaleString("en-US")} mi off`;
}

/** Other units in this fleet, closest odometer first. The current unit is left out. */
export function rankMoveUnits(
  odometer: number,
  currentVehicleId: string,
  units: readonly MoveUnitSource[]
): RankedMoveUnit[] {
  const ranked: RankedMoveUnit[] = [];
  for (const unit of units) {
    if (unit.id === currentVehicleId || unit.archivedAt) continue;
    const last = unit.lastMileage;
    const lastMileage = last == null || !Number.isFinite(last) ? null : Math.round(last);
    const gap =
      lastMileage == null || !Number.isFinite(odometer) ? null : Math.abs(Math.round(odometer) - lastMileage);
    ranked.push({
      id: unit.id,
      unitNumber: unit.unitNumber,
      label: driverUnitLabel(unit.unitNumber),
      plate: unit.plate,
      year: unit.year,
      make: unit.make,
      model: unit.model,
      lastMileage,
      gap,
      suggested: false,
    });
  }
  let best: number | null = null;
  for (const unit of ranked) {
    if (unit.gap == null) continue;
    if (best == null || unit.gap < best) best = unit.gap;
  }
  if (best != null) {
    const suggested = ranked.find((unit) => unit.gap === best);
    if (suggested) suggested.suggested = true;
  }
  ranked.sort((a, b) => {
    if (a.suggested !== b.suggested) return a.suggested ? -1 : 1;
    if (a.gap == null && b.gap == null) return a.label.localeCompare(b.label, undefined, { numeric: true });
    if (a.gap == null) return 1;
    if (b.gap == null) return -1;
    if (a.gap !== b.gap) return a.gap - b.gap;
    return a.label.localeCompare(b.label, undefined, { numeric: true });
  });
  return ranked;
}

export function cleanMoveNote(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim().slice(0, 500);
  return text || undefined;
}

export function buildUnitMoveEntry(input: {
  at: string;
  by: string;
  byUserId?: string | null;
  fromVehicleId: string;
  fromUnitNumber: string;
  toVehicleId: string;
  toUnitNumber: string;
  note?: unknown;
}): UnitMoveEntry {
  const by = input.by.replace(/\s+/g, " ").trim().slice(0, 80) || "Office";
  const byUserId = input.byUserId?.trim().slice(0, 80) || "";
  const note = cleanMoveNote(input.note);
  return {
    at: input.at,
    by,
    ...(byUserId ? { byUserId } : {}),
    fromVehicleId: input.fromVehicleId,
    fromUnitNumber: input.fromUnitNumber,
    toVehicleId: input.toVehicleId,
    toUnitNumber: input.toUnitNumber,
    ...(note ? { note } : {}),
  };
}

export function parseUnitMoves(value: unknown): UnitMoveEntry[] {
  let list = value;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: UnitMoveEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const at = typeof row.at === "string" ? row.at : "";
    const by = typeof row.by === "string" ? row.by.trim() : "";
    const fromVehicleId = typeof row.fromVehicleId === "string" ? row.fromVehicleId : "";
    const toVehicleId = typeof row.toVehicleId === "string" ? row.toVehicleId : "";
    const fromUnitNumber = typeof row.fromUnitNumber === "string" ? row.fromUnitNumber : "";
    const toUnitNumber = typeof row.toUnitNumber === "string" ? row.toUnitNumber : "";
    if (!at || !by || !fromVehicleId || !toVehicleId) continue;
    const byUserId = typeof row.byUserId === "string" ? row.byUserId.trim() : "";
    const note = cleanMoveNote(row.note);
    out.push({
      at,
      by,
      ...(byUserId ? { byUserId } : {}),
      fromVehicleId,
      fromUnitNumber,
      toVehicleId,
      toUnitNumber,
      ...(note ? { note } : {}),
    });
  }
  return out;
}

/** Drop the mileage and "this is the right unit" flags from PR #127. Keep the sticker read. */
export function clearUnitFlags(
  form: CheckoutInspectionForm | null | undefined
): CheckoutInspectionForm | undefined {
  if (!form) return undefined;
  const note = form.captureNote;
  if (!note) return form;
  const next: CaptureNote = {};
  if (note.unitSticker) next.unitSticker = note.unitSticker;
  const cleaned = cleanCaptureNote(next);
  if (!cleaned) {
    const { captureNote: _removed, ...rest } = form;
    void _removed;
    return rest;
  }
  return { ...form, captureNote: cleaned };
}

export function splitStoredKnownDamage<T extends { sourceReportId?: string }>(
  list: readonly T[],
  reportId: string
): { moving: T[]; staying: T[] } {
  const moving: T[] = [];
  const staying: T[] = [];
  for (const item of list) {
    if (item?.sourceReportId === reportId) moving.push(item);
    else staying.push(item);
  }
  return { moving, staying };
}

/**
 * A Slack reply is off unless someone checks the box, and it still needs a
 * stored thread id. The text is one short line.
 */
export function slackMoveReply(input: {
  notify: boolean;
  threadTs?: string | null;
  unitNumber: string;
  by: string;
}): { post: false; reason: "off" | "no_thread" } | { post: true; threadTs: string; text: string } {
  if (!input.notify) return { post: false, reason: "off" };
  const threadTs = input.threadTs?.trim() || "";
  if (!threadTs) return { post: false, reason: "no_thread" };
  const by = input.by.replace(/\s+/g, " ").trim().slice(0, 80) || "Office";
  return {
    post: true,
    threadTs,
    text: `Moved to ${driverUnitLabel(input.unitNumber)} by ${by}`,
  };
}

/** Wrong-unit and mileage-override alerts from a check that was filed on the wrong unit. */
export function isWrongUnitFlagAlert(
  alert: { type?: string | null; reportId?: string | null },
  reportId: string
): boolean {
  return alert.reportId === reportId && alert.type === "wrong_unit";
}
