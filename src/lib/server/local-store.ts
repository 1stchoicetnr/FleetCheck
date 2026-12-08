import type { VehicleOutOfService } from "../out-of-service";
import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import {
  SEEDED_COMPANIES,
  shouldMoveUnitToTuro,
  TURO_COMPANY_ID,
} from "@/lib/companies";
import { FLEET_SEED_CREATED_AT, SEEDED_SERVER_FLEETS } from "@/lib/fleet-catalog";
import { CheckoutReport, VehicleKnownIssue } from "@/lib/types";
import { inferPowertrain } from "@/lib/inspection-form";
import { displayPlate, normalizePlate } from "@/lib/utils";
import {
  sharedRecoveredReports,
  sharedSeedReports,
  sharedSeedVehicles,
} from "./seed-shared";
import {
  ListVehiclesOptions,
  SharedAppUser,
  SharedFleet,
  SharedOfficeAlert,
  SharedStore,
  SharedVehicle,
  UpsertVehicleInput,
} from "./shared-types";
import { SEEDED_APP_USERS } from "./seed-users";
import {
  isBeforeRolloutSlate,
  liveOdometer,
  rolloutSlateLogLines,
  rolloutUserDecision,
} from "@/lib/rollout-slate";
import {
  FleetSettings,
  DEFAULT_FLEET_SETTINGS,
} from "@/lib/fleet-settings";
import type { StoredFeedback } from "@/lib/feedback";
import type { RepairDigestItem } from "@/lib/repair-digest";
import { parseKnownDamageList } from "@/lib/known-damage";
import {
  clearUnitFlags,
  isWrongUnitFlagAlert,
  unitsShareFleet,
  type UnitMoveEntry,
} from "@/lib/move-check";

const STORE_PATH = path.join(process.cwd(), ".data", "shared.json");

let writeChain: Promise<void> = Promise.resolve();

async function readStore(): Promise<SharedStore> {
  try {
    const raw = await readFile(STORE_PATH, "utf8");
    return JSON.parse(raw) as SharedStore;
  } catch {
    return { companies: [], vehicles: [], reports: [] };
  }
}

async function writeStore(store: SharedStore): Promise<void> {
  await mkdir(path.dirname(STORE_PATH), { recursive: true });
  await writeFile(STORE_PATH, JSON.stringify(store, null, 2));
}

function enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeChain.then(fn, fn);
  writeChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function loadAndSeedUnlocked(): Promise<SharedStore> {
  const store = await readStore();
  let changed = false;
  if (store.companies.length === 0) {
    store.companies = SEEDED_COMPANIES;
    changed = true;
  } else {
    const haveCompanies = new Set(store.companies.map((company) => company.id));
    for (const company of SEEDED_COMPANIES) {
      if (!haveCompanies.has(company.id)) {
        store.companies.push(company);
        changed = true;
      }
    }
  }
  store.fleets = store.fleets ?? [];
  for (const fleet of SEEDED_SERVER_FLEETS) {
    if (store.fleets.some((item) => item.id === fleet.id)) continue;
    store.fleets.push({
      id: fleet.id,
      name: fleet.name,
      type: fleet.type,
      companyId: fleet.companyId,
      createdAt: FLEET_SEED_CREATED_AT,
    });
    changed = true;
  }
  const seedVehicles = sharedSeedVehicles();
  if (store.vehicles.length === 0) {
    store.vehicles = seedVehicles;
    changed = true;
  } else {
    const have = new Set(store.vehicles.map((v) => v.id));
    for (const vehicle of seedVehicles) {
      if (!have.has(vehicle.id)) {
        store.vehicles.push(vehicle);
        changed = true;
      }
    }
  }
  if (store.reports.length === 0) {
    store.reports = sharedSeedReports();
    changed = true;
  }
  const haveReports = new Set(store.reports.map((r) => r.id));
  for (const report of sharedRecoveredReports()) {
    if (!haveReports.has(report.id)) {
      store.reports.unshift(report);
      changed = true;
    }
  }
  if (!store.users?.length) {
    store.users = SEEDED_APP_USERS;
    changed = true;
  }
  for (const vehicle of store.vehicles) {
    if (!shouldMoveUnitToTuro(vehicle)) continue;
    vehicle.companyId = TURO_COMPANY_ID;
    changed = true;
  }
  const turoVehicleIds = new Set(
    store.vehicles
      .filter((vehicle) => vehicle.companyId === TURO_COMPANY_ID)
      .map((vehicle) => vehicle.id)
  );
  for (const report of store.reports) {
    if (!turoVehicleIds.has(report.vehicleId) || report.companyId === TURO_COMPANY_ID) {
      continue;
    }
    report.companyId = TURO_COMPANY_ID;
    changed = true;
  }
  for (const vehicle of store.vehicles) {
    const current = (store.fleets ?? []).find((fleet) => fleet.id === vehicle.fleetId);
    if (vehicle.fleetId && (!current || current.companyId !== vehicle.companyId)) {
      delete vehicle.fleetId;
      changed = true;
    }
    if (vehicle.fleetId) continue;
    const matches = (store.fleets ?? []).filter(
      (fleet) => fleet.companyId === vehicle.companyId && !fleet.archivedAt
    );
    if (matches.length !== 1) continue;
    vehicle.fleetId = matches[0].id;
    changed = true;
  }
  if (!store.rolloutSlateAt) {
    const appliedAt = new Date().toISOString();
    const before = {
      openReports: store.reports.filter((report) => !report.archivedAt).length,
      pendingReports: store.reports.filter(
        (report) => !report.archivedAt && report.reviewStatus === "pending"
      ).length,
      openAlerts: (store.alerts ?? []).filter((alert) => !alert.archivedAt).length,
    };
    let archivedReports = 0;
    store.reports = store.reports.map((report) => {
      if (report.archivedAt || !isBeforeRolloutSlate(report.createdAt)) return report;
      archivedReports += 1;
      return { ...report, archivedAt: appliedAt };
    });
    let archivedAlerts = 0;
    store.alerts = (store.alerts ?? []).map((alert) => {
      if (alert.archivedAt || !isBeforeRolloutSlate(alert.createdAt)) return alert;
      archivedAlerts += 1;
      return { ...alert, archivedAt: appliedAt };
    });
    const deactivated = [];
    const kept = [];
    const ambiguous = [];
    for (const user of store.users ?? []) {
      const decision = rolloutUserDecision({
        id: user.id,
        name: user.name,
        email: user.email,
        createdAt: user.createdAt,
      });
      if (decision.action === "keep") {
        kept.push({ id: user.id, name: user.name, email: user.email, reason: decision.reason });
        continue;
      }
      if (decision.action === "ambiguous") {
        ambiguous.push({
          id: user.id,
          name: user.name,
          email: user.email,
          reason: decision.reason,
        });
        continue;
      }
      const alreadyInactive = user.active === false;
      user.active = false;
      deactivated.push({
        id: user.id,
        name: user.name,
        email: user.email,
        reason: decision.reason,
        alreadyInactive,
      });
    }
    let mileageCleared = 0;
    let mileageFromLive = 0;
    for (const vehicle of store.vehicles) {
      const odometer = liveOdometer(store.reports, vehicle.id);
      if (odometer == null) {
        if (vehicle.lastMileage != null) mileageCleared += 1;
        delete vehicle.lastMileage;
      } else {
        vehicle.lastMileage = odometer;
        mileageFromLive += 1;
      }
    }
    store.rolloutSlateAt = appliedAt;
    const after = {
      openReports: store.reports.filter((report) => !report.archivedAt).length,
      pendingReports: store.reports.filter(
        (report) => !report.archivedAt && report.reviewStatus === "pending"
      ).length,
      openAlerts: (store.alerts ?? []).filter((alert) => !alert.archivedAt).length,
    };
    for (const line of rolloutSlateLogLines({
      alreadyApplied: false,
      appliedAt,
      before,
      after,
      archivedReports,
      archivedAlerts,
      deactivated,
      kept,
      ambiguous,
      mileageCleared,
      mileageFromLive,
    })) {
      console.log(line);
    }
    changed = true;
  }
  if (changed) await writeStore(store);
  return store;
}

function applyLiveMileage(store: SharedStore, vehicleId: string) {
  const vehicle = store.vehicles.find((item) => item.id === vehicleId);
  if (!vehicle) return;
  const odometer = liveOdometer(store.reports, vehicleId);
  if (odometer == null) delete vehicle.lastMileage;
  else vehicle.lastMileage = odometer;
}

export async function localListUsers(): Promise<SharedAppUser[]> {
  const store = await localEnsureSeed();
  return [...(store.users ?? [])].sort((a, b) => a.name.localeCompare(b.name));
}

export async function localInsertUser(user: SharedAppUser): Promise<SharedAppUser> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    store.users = store.users ?? [];
    if (store.users.some((item) => item.email.toLowerCase() === user.email.toLowerCase())) {
      throw new Error("A user with that email already exists");
    }
    store.users.push(user);
    await writeStore(store);
    return user;
  });
}

export async function localUpdateUser(
  id: string,
  patch: Partial<Pick<SharedAppUser, "name" | "email" | "role" | "active">>
): Promise<SharedAppUser | undefined> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const users = store.users ?? [];
    const idx = users.findIndex((user) => user.id === id);
    if (idx < 0) return undefined;
    const next: SharedAppUser = {
      ...users[idx],
      name: patch.name?.trim() || users[idx].name,
      email: patch.email?.trim().toLowerCase() || users[idx].email,
      role: patch.role || users[idx].role,
      active: typeof patch.active === "boolean" ? patch.active : users[idx].active,
    };
    users[idx] = next;
    store.users = users;
    await writeStore(store);
    return next;
  });
}

export async function localEnsureSeed(): Promise<SharedStore> {
  return enqueueWrite(() => loadAndSeedUnlocked());
}

export async function localListCompanies() {
  const store = await localEnsureSeed();
  return store.companies;
}

export async function localListVehicles(
  companyId?: string,
  options?: ListVehiclesOptions
): Promise<SharedVehicle[]> {
  const store = await localEnsureSeed();
  return store.vehicles.filter((v) => {
    if (companyId && v.companyId !== companyId) return false;
    if (!options?.includeArchived && v.archivedAt) return false;
    return true;
  });
}

export async function localGetVehicle(id: string): Promise<SharedVehicle | undefined> {
  const store = await localEnsureSeed();
  return store.vehicles.find((v) => v.id === id);
}

export async function localFindVehicleByPlate(
  companyId: string,
  plate: string
): Promise<SharedVehicle | undefined> {
  const store = await localEnsureSeed();
  const wanted = normalizePlate(plate);
  return store.vehicles.find(
    (v) =>
      v.companyId === companyId &&
      (normalizePlate(v.plate) === wanted || normalizePlate(v.unitNumber) === wanted)
  );
}

export async function localUpsertVehicle(
  input: UpsertVehicleInput
): Promise<SharedVehicle> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const plateKey = normalizePlate(input.plate);
    const plate = displayPlate(input.plate);
    const existing = store.vehicles.find(
      (v) =>
        v.companyId === input.companyId &&
        (normalizePlate(v.plate) === plateKey ||
          normalizePlate(v.unitNumber) === plateKey)
    );
    let fleetId = input.fleetId || existing?.fleetId;
    if (input.fleetId) {
      const fleet = (store.fleets ?? []).find((item) => item.id === input.fleetId);
      if (!fleet || fleet.companyId !== input.companyId) {
        throw new Error("Fleet not found");
      }
      fleetId = input.fleetId;
    } else if (!fleetId) {
      const matches = (store.fleets ?? []).filter(
        (fleet) => fleet.companyId === input.companyId && !fleet.archivedAt
      );
      if (matches.length === 1) fleetId = matches[0].id;
    }
    const now = new Date().toISOString();
    const vehicle: SharedVehicle = {
      id: existing?.id ?? `vehicle-${input.companyId}-${plateKey.toLowerCase()}`,
      companyId: input.companyId,
      fleetId: fleetId || undefined,
      unitNumber: (input.unitNumber || existing?.unitNumber || plate).trim(),
      plate,
      make: input.make.trim(),
      model: input.model.trim(),
      year: Number(input.year),
      lastMileage: existing?.lastMileage,
      archivedAt: existing?.archivedAt,
      lastOilChangeMileage: existing?.lastOilChangeMileage,
      knownIssue: existing?.knownIssue,
      outOfService: existing?.outOfService,
      powertrain: inferPowertrain(
        input.make,
        input.model,
        input.powertrain ?? existing?.powertrain
      ),
      createdAt: existing?.createdAt ?? now,
    };
    if (existing) {
      const idx = store.vehicles.findIndex((v) => v.id === existing.id);
      store.vehicles[idx] = vehicle;
    } else {
      store.vehicles.push(vehicle);
    }
    await writeStore(store);
    return vehicle;
  });
}

export async function localListFleets(includeArchived = false): Promise<SharedFleet[]> {
  const store = await localEnsureSeed();
  return (store.fleets ?? [])
    .filter((fleet) => includeArchived || !fleet.archivedAt)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function localInsertFleet(fleet: SharedFleet): Promise<SharedFleet> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    store.fleets = store.fleets ?? [];
    const company = store.companies.find((item) => item.id === fleet.companyId);
    if (!company) throw new Error("Fleet not found");
    store.fleets.push(fleet);
    await writeStore(store);
    return fleet;
  });
}

export async function localUpdateFleet(
  id: string,
  patch: { name?: string; archived?: boolean }
): Promise<SharedFleet | undefined> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const fleets = store.fleets ?? [];
    const idx = fleets.findIndex((fleet) => fleet.id === id);
    if (idx < 0) return undefined;
    const next: SharedFleet = {
      ...fleets[idx],
      name: patch.name?.trim() || fleets[idx].name,
    };
    if (typeof patch.archived === "boolean") {
      if (patch.archived) next.archivedAt = new Date().toISOString();
      else delete next.archivedAt;
    }
    fleets[idx] = next;
    store.fleets = fleets;
    await writeStore(store);
    return next;
  });
}

export async function localDeleteFleet(id: string): Promise<boolean> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const before = store.fleets?.length ?? 0;
    store.fleets = (store.fleets ?? []).filter((fleet) => fleet.id !== id);
    const removed = store.fleets.length !== before;
    if (removed) await writeStore(store);
    return removed;
  });
}

export async function localSetVehicleArchived(
  id: string,
  archived: boolean
): Promise<SharedVehicle | undefined> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const idx = store.vehicles.findIndex((v) => v.id === id);
    if (idx < 0) return undefined;
    store.vehicles[idx] = {
      ...store.vehicles[idx],
      archivedAt: archived ? new Date().toISOString() : undefined,
    };
    if (!archived) delete store.vehicles[idx].archivedAt;
    await writeStore(store);
    return store.vehicles[idx];
  });
}

export async function localSetVehiclePowertrain(
  id: string,
  powertrain: "gas" | "ev"
): Promise<SharedVehicle | undefined> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const idx = store.vehicles.findIndex((v) => v.id === id);
    if (idx < 0) return undefined;
    store.vehicles[idx] = {
      ...store.vehicles[idx],
      powertrain,
    };
    await writeStore(store);
    return store.vehicles[idx];
  });
}

export async function localSetVehicleOutOfService(
  id: string,
  value: VehicleOutOfService | null
): Promise<SharedVehicle | undefined> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const idx = store.vehicles.findIndex((v) => v.id === id);
    if (idx < 0) return undefined;
    const next = { ...store.vehicles[idx] };
    if (value) next.outOfService = value;
    else delete next.outOfService;
    store.vehicles[idx] = next;
    await writeStore(store);
    return next;
  });
}

export async function localSetVehicleService(
  id: string,
  patch: {
    knownIssue?: VehicleKnownIssue | null;
    lastOilChangeMileage?: number | null;
  }
): Promise<SharedVehicle | undefined> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const idx = store.vehicles.findIndex((v) => v.id === id);
    if (idx < 0) return undefined;
    const next = { ...store.vehicles[idx] };
    if (patch.knownIssue !== undefined) {
      if (patch.knownIssue) next.knownIssue = patch.knownIssue;
      else delete next.knownIssue;
    }
    if (patch.lastOilChangeMileage !== undefined) {
      if (patch.lastOilChangeMileage == null) delete next.lastOilChangeMileage;
      else next.lastOilChangeMileage = patch.lastOilChangeMileage;
    }
    store.vehicles[idx] = next;
    await writeStore(store);
    return next;
  });
}

export async function localListReports(): Promise<CheckoutReport[]> {
  const store = await localEnsureSeed();
  return [...store.reports].sort(
    (a, b) =>
      new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime()
  );
}

export async function localGetReport(id: string): Promise<CheckoutReport | undefined> {
  const store = await localEnsureSeed();
  return store.reports.find((r) => r.id === id);
}

export async function localFindReportByIdempotency(
  key: string
): Promise<CheckoutReport | undefined> {
  const store = await localEnsureSeed();
  return store.reports.find((report) => report.idempotencyKey === key);
}

function storedKnown<T extends { vehicleId?: string }>(list: T[]): Omit<T, "vehicleId">[] {
  return list.map((item) => {
    const { vehicleId: _vehicleId, ...rest } = item;
    void _vehicleId;
    return rest;
  });
}

/** One write: the check, its alerts, digest rows, and known-damage links move together. */
export async function localMoveCheckout(input: {
  reportId: string;
  targetVehicleId: string;
  entry: UnitMoveEntry;
  alertLabel: string;
  digestLabel: string;
}): Promise<CheckoutReport | undefined> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const idx = store.reports.findIndex((report) => report.id === input.reportId);
    if (idx < 0) return undefined;
    const report = store.reports[idx];
    const source = store.vehicles.find((vehicle) => vehicle.id === report.vehicleId);
    const target = store.vehicles.find((vehicle) => vehicle.id === input.targetVehicleId);
    if (!source || !target || source.id === target.id || target.archivedAt) return undefined;
    if (!unitsShareFleet(source, target)) return undefined;
    const next: CheckoutReport = {
      ...report,
      vehicleId: target.id,
      unitNumber: target.unitNumber,
      plate: target.plate,
      year: target.year,
      make: target.make,
      model: target.model,
      inspectionForm: clearUnitFlags(report.inspectionForm),
      unitMoves: [...(report.unitMoves ?? []), input.entry],
    };
    store.reports[idx] = next;
    store.alerts = (store.alerts ?? []).flatMap((alert) => {
      if (alert.reportId !== report.id) return [alert];
      if (isWrongUnitFlagAlert(alert, report.id)) return [];
      return [{ ...alert, vehicleId: target.id, vehiclePlate: input.alertLabel }];
    });
    store.repairDigest = (store.repairDigest ?? []).map((item) =>
      item.reportId === report.id
        ? { ...item, vehicleId: target.id, unitLabel: input.digestLabel }
        : item
    );
    const known = { ...(store.knownDamage ?? {}) };
    const sourceList = parseKnownDamageList(known[source.id] ?? [], source.id);
    const moving = sourceList.filter((item) => item.sourceReportId === report.id);
    if (moving.length) {
      const staying = sourceList.filter((item) => item.sourceReportId !== report.id);
      const targetList = parseKnownDamageList(known[target.id] ?? [], target.id);
      known[source.id] = storedKnown(staying);
      known[target.id] = storedKnown([...targetList, ...moving]);
      store.knownDamage = known;
    }
    applyLiveMileage(store, source.id);
    applyLiveMileage(store, target.id);
    await writeStore(store);
    return next;
  });
}

export async function localPutReport(report: CheckoutReport): Promise<CheckoutReport> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    if (report.idempotencyKey) {
      const existing = store.reports.find(
        (row) => row.idempotencyKey === report.idempotencyKey && row.id !== report.id
      );
      if (existing) return existing;
    }
    const idx = store.reports.findIndex((r) => r.id === report.id);
    if (idx >= 0) store.reports[idx] = report;
    else store.reports.unshift(report);
    applyLiveMileage(store, report.vehicleId);
    await writeStore(store);
    return report;
  });
}

export async function localSetReportArchived(
  id: string,
  archived: boolean
): Promise<CheckoutReport | undefined> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const idx = store.reports.findIndex((report) => report.id === id);
    if (idx < 0) return undefined;
    const next = { ...store.reports[idx] };
    if (archived) next.archivedAt = new Date().toISOString();
    else delete next.archivedAt;
    store.reports[idx] = next;
    applyLiveMileage(store, next.vehicleId);
    await writeStore(store);
    return next;
  });
}

export async function localDeleteReport(id: string): Promise<boolean> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const idx = store.reports.findIndex((report) => report.id === id);
    if (idx < 0) return false;
    store.reports.splice(idx, 1);
    store.alerts = (store.alerts ?? []).filter((alert) => alert.reportId !== id);
    await writeStore(store);
    return true;
  });
}

export async function localListAlerts(includeArchived = false): Promise<SharedOfficeAlert[]> {
  const store = await localEnsureSeed();
  const alerts = [...(store.alerts ?? [])].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
  );
  if (includeArchived) return alerts;
  return alerts.filter((alert) => !alert.archivedAt);
}

export async function localInsertAlert(alert: SharedOfficeAlert): Promise<void> {
  await enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    store.alerts = store.alerts ?? [];
    if (store.alerts.some((item) => item.id === alert.id)) return;
    store.alerts.unshift(alert);
    await writeStore(store);
  });
}

export async function localSetAlertArchived(
  id: string,
  archived: boolean
): Promise<SharedOfficeAlert | undefined> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const alerts = store.alerts ?? [];
    const idx = alerts.findIndex((alert) => alert.id === id);
    if (idx < 0) return undefined;
    const next = { ...alerts[idx] };
    if (archived) next.archivedAt = new Date().toISOString();
    else delete next.archivedAt;
    alerts[idx] = next;
    store.alerts = alerts;
    await writeStore(store);
    return next;
  });
}

export async function localSetAlertsRead(
  ids: string[],
  read: boolean,
  readBy: string | null
): Promise<SharedOfficeAlert[]> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const alerts = store.alerts ?? [];
    const at = new Date().toISOString();
    const changed: SharedOfficeAlert[] = [];
    for (let i = 0; i < alerts.length; i += 1) {
      if (!ids.includes(alerts[i].id)) continue;
      const next: SharedOfficeAlert = { ...alerts[i], read };
      if (read) {
        next.readAt = at;
        if (readBy) next.readBy = readBy;
        else delete next.readBy;
      } else {
        delete next.readAt;
        delete next.readBy;
      }
      alerts[i] = next;
      changed.push(next);
    }
    store.alerts = alerts;
    if (changed.length) await writeStore(store);
    return changed;
  });
}

export async function localDeleteAlert(id: string): Promise<boolean> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const alerts = store.alerts ?? [];
    const idx = alerts.findIndex((alert) => alert.id === id);
    if (idx < 0) return false;
    alerts.splice(idx, 1);
    store.alerts = alerts;
    await writeStore(store);
    return true;
  });
}

export async function localPatchReport(
  id: string,
  patch: Partial<CheckoutReport>
): Promise<CheckoutReport | undefined> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const idx = store.reports.findIndex((r) => r.id === id);
    if (idx < 0) return undefined;
    store.reports[idx] = { ...store.reports[idx], ...patch };
    await writeStore(store);
    return store.reports[idx];
  });
}

export async function localGetFleetSettings(): Promise<FleetSettings> {
  const store = await localEnsureSeed();
  return {
    ...DEFAULT_FLEET_SETTINGS,
    ...(store.settings ?? {}),
  };
}

export async function localReadCompanySettings(): Promise<unknown> {
  const store = await localEnsureSeed();
  return store.companySettings ?? null;
}

export async function localWriteCompanySettings(value: unknown): Promise<void> {
  await enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    store.companySettings = value;
    await writeStore(store);
  });
}

export async function localSetFleetSettings(
  patch: Partial<FleetSettings>
): Promise<FleetSettings> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const next: FleetSettings = {
      ...DEFAULT_FLEET_SETTINGS,
      ...(store.settings ?? {}),
      ...patch,
    };
    store.settings = next;
    await writeStore(store);
    return next;
  });
}

export async function localInsertFeedback(
  entry: StoredFeedback
): Promise<StoredFeedback> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    store.feedback = [entry, ...(store.feedback ?? [])].slice(0, 100);
    await writeStore(store);
    return entry;
  });
}

export async function localListFeedback(): Promise<StoredFeedback[]> {
  const store = await localEnsureSeed();
  return [...(store.feedback ?? [])].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  );
}

export async function localSetFeedbackDelivery(
  id: string,
  deliveredVia: StoredFeedback["deliveredVia"]
): Promise<void> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const idx = (store.feedback ?? []).findIndex((item) => item.id === id);
    if (idx < 0) return;
    store.feedback![idx] = { ...store.feedback![idx], deliveredVia };
    await writeStore(store);
  });
}

export async function localGetKnownDamage(vehicleId: string): Promise<unknown[] | undefined> {
  const store = await localEnsureSeed();
  if (!store.vehicles.some((vehicle) => vehicle.id === vehicleId)) return undefined;
  return store.knownDamage?.[vehicleId] ?? [];
}

export async function localSetKnownDamage(vehicleId: string, list: unknown[]): Promise<boolean> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    if (!store.vehicles.some((vehicle) => vehicle.id === vehicleId)) return false;
    store.knownDamage = { ...(store.knownDamage ?? {}), [vehicleId]: list };
    await writeStore(store);
    return true;
  });
}

export async function localEnqueueRepairDigest(item: RepairDigestItem): Promise<void> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const queue = store.repairDigest ?? [];
    if (queue.some((row) => row.id === item.id)) return;
    store.repairDigest = [...queue, item];
    await writeStore(store);
  });
}

/** Mark undigested rows and return them. A second call returns none. */
export async function localClaimRepairDigest(digestKey: string, at: string): Promise<RepairDigestItem[]> {
  return enqueueWrite(async () => {
    const store = await loadAndSeedUnlocked();
    const queue = store.repairDigest ?? [];
    const claimed = queue.filter((row) => !row.digestedAt);
    if (!claimed.length) return [];
    const ids = new Set(claimed.map((row) => row.id));
    store.repairDigest = queue.map((row) =>
      ids.has(row.id) ? { ...row, digestedAt: at, digestKey } : row
    );
    await writeStore(store);
    return claimed.map((row) => ({ ...row, digestedAt: at, digestKey }));
  });
}

export async function localListKnownDamage(): Promise<Array<{ vehicle: SharedVehicle; list: unknown[] }>> {
  const store = await localEnsureSeed();
  return store.vehicles
    .filter((vehicle) => !vehicle.archivedAt && store.knownDamage?.[vehicle.id]?.length)
    .map((vehicle) => ({ vehicle, list: store.knownDamage?.[vehicle.id] ?? [] }));
}
