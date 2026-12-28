import { parseOutOfService, type VehicleOutOfService } from "../out-of-service";
import { neon } from "@neondatabase/serverless";
import { SEEDED_COMPANIES, TURO_COMPANY_ID, shouldMoveUnitToTuro } from "@/lib/companies";
import { FLEET_SEED_CREATED_AT, SEEDED_SERVER_FLEETS } from "@/lib/fleet-catalog";
import {
  CheckoutInspectionForm,
  inferPowertrain,
} from "@/lib/inspection-form";
import {
  CheckoutReport,
  CheckoutReviewStatus,
  Company,
  PhotoAngle,
  VehicleKnownIssue,
  VehiclePhoto,
} from "@/lib/types";
import { displayPlate, normalizePlate } from "@/lib/utils";
import { getDatabaseUrl } from "./shared-config";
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
  SharedVehicle,
  UpsertVehicleInput,
} from "./shared-types";
import type { FleetSettings } from "@/lib/fleet-settings";
import { DEFAULT_FLEET_SETTINGS } from "@/lib/fleet-settings";
import { SEEDED_APP_USERS } from "./seed-users";
import * as orgData from "./org-data";
import { applyOrgStamp } from "./org-stamp";
import { HISTORICAL_SENT_BEFORE } from "@/lib/delivery-status";
import { rolloutSlateLogLines } from "@/lib/rollout-slate";
import { orgFromSession } from "./org-scope";
import { parseUnitMoves } from "@/lib/move-check";
import { carryOverMemberships } from "./auth-accounts";
import type { UserRole } from "@/lib/types";

function sqlClient() {
  const url = getDatabaseUrl();
  if (!url) throw new Error("DATABASE_URL is not set");
  return neon(url);
}

function orgDb() {
  const sql = sqlClient();
  return {
    query: async (text: string, params?: unknown[]) =>
      (await sql.query(text, params ?? [])) as Array<Record<string, unknown>>,
  };
}

export function pgDb() {
  return orgDb();
}

type ReportRow = {
  id: string;
  company_id: string;
  vehicle_id: string;
  unit_number: string;
  plate: string | null;
  year: number;
  make: string;
  model: string;
  odometer: number;
  driver_name: string;
  dispatcher_name: string;
  type: CheckoutReport["type"];
  status: "uploading" | "complete";
  completed_at: string;
  review_status: CheckoutReviewStatus;
  review_notes: string | null;
  new_damage_notes: string | null;
  retake_angles: PhotoAngle[] | null;
  reviewed_at: string | null;
  reviewed_by: string | null;
  flagged: boolean;
  photos: VehiclePhoto[];
  created_at: string;
  signature_data_url: string | null;
  signed_at: string | null;
  inspection_form: CheckoutInspectionForm | null;
  archived_at?: string | null;
  idempotency_key?: string | null;
  sent_at?: string | null;
  driver_user_id?: string | null;
  unit_moves?: unknown;
};

function rowToReport(row: ReportRow): CheckoutReport {
  const unitMoves = parseUnitMoves(row.unit_moves);
  return {
    id: row.id,
    companyId: row.company_id,
    vehicleId: row.vehicle_id,
    unitNumber: row.unit_number,
    plate: row.plate ?? undefined,
    year: Number(row.year),
    make: row.make,
    model: row.model,
    odometer: Number(row.odometer),
    driverName: row.driver_name,
    dispatcherName: row.dispatcher_name,
    type: row.type,
    photos: (row.photos ?? []).map((photo) => ({
    ...photo,
    dataUrl: photo.dataUrl || "",
  })),
    status: row.sent_at || row.status !== "uploading" ? "complete" : "uploading",
    completedAt: new Date(row.completed_at).toISOString(),
    reviewStatus: row.review_status,
    reviewNotes: row.review_notes ?? undefined,
    newDamageNotes: row.new_damage_notes ?? undefined,
    retakeAngles: row.retake_angles ?? undefined,
    reviewedAt: row.reviewed_at
      ? new Date(row.reviewed_at).toISOString()
      : undefined,
    reviewedBy: row.reviewed_by ?? undefined,
    flagged: Boolean(row.flagged),
    synced: true,
    createdAt: new Date(row.created_at).toISOString(),
    signatureDataUrl: row.signature_data_url ?? undefined,
    signedAt: row.signed_at ? new Date(row.signed_at).toISOString() : undefined,
    inspectionForm: row.inspection_form ?? undefined,
    idempotencyKey: row.idempotency_key ?? undefined,
    sentAt: row.sent_at ? new Date(row.sent_at).toISOString() : undefined,
    driverUserId: row.driver_user_id ?? undefined,
    archivedAt: row.archived_at
      ? new Date(row.archived_at).toISOString()
      : undefined,
    unitMoves: unitMoves.length ? unitMoves : undefined,
  };
}

let migrated = false;
let migrating: Promise<void> | null = null;

/**
 * Bump this whenever pgMigrateAndSeed changes (new table, column, index, seed
 * or one-time fix). While the database already has this version, a new server
 * instance skips the ~100 one-by-one setup queries and makes one quick check.
 */
export const SCHEMA_VERSION = "2026-12-08.1";

async function schemaIsCurrent(): Promise<boolean> {
  try {
    const rows = (await sqlClient().query(
      "SELECT value FROM app_meta WHERE key = 'schema_version'"
    )) as Array<{ value?: string }>;
    return rows[0]?.value === SCHEMA_VERSION;
  } catch {
    return false;
  }
}

/**
 * Runs once per server instance. Requests that arrive together on a cold
 * instance share one run instead of each doing the full setup.
 */
export async function pgMigrateAndSeed(): Promise<void> {
  if (migrated) return;
  if (!migrating) {
    migrating = (async () => {
      if (!(await schemaIsCurrent())) {
        await runMigrateAndSeed();
        const sql = sqlClient();
        await sql`CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;
        await sql`
          INSERT INTO app_meta (key, value) VALUES ('schema_version', ${SCHEMA_VERSION})
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
        `;
      }
      migrated = true;
    })().finally(() => {
      migrating = null;
    });
  }
  await migrating;
}

async function runMigrateAndSeed(): Promise<void> {
  const sql = sqlClient();
  await sql`
    CREATE TABLE IF NOT EXISTS companies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      checklist_id TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS vehicles (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      unit_number TEXT NOT NULL,
      plate TEXT NOT NULL,
      make TEXT NOT NULL,
      model TEXT NOT NULL,
      year INT NOT NULL,
      last_mileage INT,
      created_at TIMESTAMPTZ NOT NULL
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS checkout_reports (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      vehicle_id TEXT NOT NULL,
      unit_number TEXT NOT NULL,
      year INT NOT NULL,
      make TEXT NOT NULL,
      model TEXT NOT NULL,
      odometer INT NOT NULL,
      driver_name TEXT NOT NULL,
      dispatcher_name TEXT NOT NULL,
      type TEXT NOT NULL,
      status TEXT NOT NULL,
      completed_at TIMESTAMPTZ NOT NULL,
      review_status TEXT NOT NULL,
      review_notes TEXT,
      new_damage_notes TEXT,
      retake_angles JSONB,
      reviewed_at TIMESTAMPTZ,
      reviewed_by TEXT,
      flagged BOOLEAN NOT NULL DEFAULT FALSE,
      photos JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS checkout_reports_vehicle_idx ON checkout_reports (vehicle_id)`;
  await sql`CREATE INDEX IF NOT EXISTS checkout_reports_company_idx ON checkout_reports (company_id)`;
  await sql`CREATE INDEX IF NOT EXISTS checkout_reports_review_idx ON checkout_reports (review_status)`;
  await sql`CREATE INDEX IF NOT EXISTS checkout_reports_completed_idx ON checkout_reports (completed_at DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS checkout_reports_vehicle_completed_idx ON checkout_reports (vehicle_id, completed_at DESC)`;
  await sql`ALTER TABLE checkout_reports ADD COLUMN IF NOT EXISTS plate TEXT`;
  await sql`ALTER TABLE checkout_reports ADD COLUMN IF NOT EXISTS signature_data_url TEXT`;
  await sql`ALTER TABLE checkout_reports ADD COLUMN IF NOT EXISTS signed_at TIMESTAMPTZ`;
  await sql`ALTER TABLE checkout_reports ADD COLUMN IF NOT EXISTS inspection_form JSONB`;
  await sql`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`;
  await sql`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS fleet_id TEXT`;
  await sql`
    CREATE TABLE IF NOT EXISTS fleets (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      archived_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS fleets_org_idx ON fleets (org_id)`;
  await sql`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS powertrain TEXT`;
  await sql`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS last_oil_change_mileage INT`;
  await sql`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS known_issue JSONB`;
  // Known damage list per unit (additive, nullable; null = none).
  await sql`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS known_damage JSONB`;
  await sql`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS out_of_service JSONB`;
  await sql`ALTER TABLE checkout_reports ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`;
  await sql`
    CREATE TABLE IF NOT EXISTS fleet_alerts (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      message TEXT NOT NULL,
      vehicle_id TEXT NOT NULL,
      vehicle_plate TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      report_id TEXT,
      created_at TIMESTAMPTZ NOT NULL,
      read BOOLEAN NOT NULL DEFAULT FALSE,
      archived_at TIMESTAMPTZ
    )
  `;
  // Org-wide read state (additive, nullable; old rows = unread until marked).
  await sql`ALTER TABLE fleet_alerts ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ`;
  await sql`ALTER TABLE fleet_alerts ADD COLUMN IF NOT EXISTS read_by TEXT`;
  await sql`
    CREATE TABLE IF NOT EXISTS fleet_settings (
      id TEXT PRIMARY KEY,
      allow_driver_add_vehicles BOOLEAN NOT NULL DEFAULT FALSE
    )
  `;
  await sql`ALTER TABLE fleet_settings ADD COLUMN IF NOT EXISTS settings_json JSONB`;
  await sql`
    CREATE TABLE IF NOT EXISTS app_users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL
    )
  `;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS password_hash TEXT`;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS phone TEXT`;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS access_status TEXT NOT NULL DEFAULT 'active'`;
  await sql`
    CREATE TABLE IF NOT EXISTS user_fleets (
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      fleet_id TEXT NOT NULL,
      PRIMARY KEY (org_id, user_id, fleet_id)
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS org_memberships (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      UNIQUE (org_id, user_id)
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      org_id TEXT NOT NULL,
      role TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS auth_invites (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      user_id TEXT,
      email TEXT,
      name TEXT,
      role TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL
    )
  `;
  const db = orgDb();
  await applyOrgStamp(db);
  await sql`
    CREATE TABLE IF NOT EXISTS slack_deliveries (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      report_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TIMESTAMPTZ,
      last_error TEXT,
      sent_at TIMESTAMPTZ,
      body TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (org_id, report_id, kind)
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS repair_digest_items (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      report_id TEXT NOT NULL,
      vehicle_id TEXT NOT NULL,
      unit_label TEXT NOT NULL,
      summary TEXT NOT NULL,
      found_by TEXT NOT NULL,
      found_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      digested_at TIMESTAMPTZ,
      digest_key TEXT
    )
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS repair_digest_items_pending_idx
    ON repair_digest_items (org_id, created_at)
    WHERE digested_at IS NULL
  `;
  await sql`ALTER TABLE checkout_reports ADD COLUMN IF NOT EXISTS idempotency_key TEXT`;
  await sql`ALTER TABLE checkout_reports ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ`;
  await sql`ALTER TABLE checkout_reports ADD COLUMN IF NOT EXISTS driver_user_id TEXT`;
  await sql`ALTER TABLE checkout_reports ADD COLUMN IF NOT EXISTS unit_moves JSONB`;
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS checkout_reports_org_idempotency_idx
    ON checkout_reports (org_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL
  `;
  const orgId = orgFromSession();
  await orgData.seedFleetSettings(db, orgId);
  for (const user of SEEDED_APP_USERS) {
    await orgData.seedUser(db, orgId, user);
  }
  const memberRows = await orgData.listUsers(db, orgId);
  await carryOverMemberships(
    db,
    orgId,
    memberRows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      role: String(row.role),
    }))
  );
  for (const company of SEEDED_COMPANIES) {
    await orgData.seedCompany(db, orgId, company);
  }
  const parkedWithOther = await orgData.vehiclesOutsideFleet(db, orgId, TURO_COMPANY_ID);
  for (const row of parkedWithOther) {
    const unit = {
      companyId: String(row.company_id),
      unitNumber: String(row.unit_number),
      plate: String(row.plate),
    };
    if (!shouldMoveUnitToTuro(unit)) continue;
    await orgData.moveVehicleToFleet(db, orgId, String(row.id), TURO_COMPANY_ID);
  }
  await orgData.alignReportsWithFleet(db, orgId, TURO_COMPANY_ID);
  for (const fleet of SEEDED_SERVER_FLEETS) {
    await orgData.seedFleet(db, orgId, {
      id: fleet.id,
      companyId: fleet.companyId,
      name: fleet.name,
      type: fleet.type,
      createdAt: FLEET_SEED_CREATED_AT,
    });
  }
  for (const vehicle of sharedSeedVehicles()) {
    await orgData.seedVehicle(db, orgId, {
      id: vehicle.id,
      companyId: vehicle.companyId,
      unitNumber: vehicle.unitNumber,
      plate: vehicle.plate,
      make: vehicle.make,
      model: vehicle.model,
      year: vehicle.year,
      lastMileage: vehicle.lastMileage ?? null,
      createdAt: vehicle.createdAt,
      powertrain: vehicle.powertrain ?? "gas",
    });
  }
  for (const fleet of SEEDED_SERVER_FLEETS) {
    await orgData.assignVehiclesToFleet(db, orgId, fleet.id, fleet.companyId);
  }

  if (!(await orgData.hasAnyReport(db, orgId))) {
    for (const report of sharedSeedReports()) {
      await upsertReportRow(orgId, report);
    }
  }

  for (const report of sharedRecoveredReports()) {
    if (!(await orgData.reportExists(db, orgId, report.id))) {
      await upsertReportRow(orgId, report);
    }
  }

  if (await orgData.restoreReplacedFrontPhoto(db, orgId)) {
    console.log(
      "[front-photo] restored original front on 1792511911545-kehi03k"
    );
  }

  const sentBackfill = await orgData.backfillHistoricalSent(
    db,
    orgId,
    HISTORICAL_SENT_BEFORE
  );
  if (sentBackfill > 0) {
    console.log(`[delivery] marked ${sentBackfill} existing checks as sent`);
  }

  const ownerEmailChanges = await orgData.applyOwnerEmailSwap(db, orgId);
  if (ownerEmailChanges > 0) {
    console.log(`[owner-email] updated ${ownerEmailChanges} account rows`);
  }

  const slate = await orgData.applyRolloutSlate(db, orgId, new Date().toISOString());
  if (slate) {
    for (const line of rolloutSlateLogLines(slate)) console.log(line);
  }

  const managerRole = await orgData.applyManagerRoleMigration(
    db,
    orgId,
    new Date().toISOString()
  );
  if (!managerRole.alreadyApplied) {
    console.log(
      `[manager-role] office memberships left as office: ${managerRole.officeCount}`
    );
  }

  const seededKnown = await orgData.seedRadCabKnownNotFixing(db, orgId);
  if (seededKnown > 0) {
    console.log(`[known-damage] seeded ${seededKnown} Rad Cab items`);
  }
}

export async function pgAssertFleetInOrg(orgId: string, fleetId: string): Promise<void> {
  await pgMigrateAndSeed();
  await orgData.assertFleetInOrg(orgDb(), orgId, fleetId);
}

export async function pgListCompanies(orgId: string): Promise<Company[]> {
  await pgMigrateAndSeed();
  const rows = await orgData.listCompanies(orgDb(), orgId);
  return rows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    checklistId: row.checklist_id as Company["checklistId"],
    createdAt: new Date(String(row.created_at)).toISOString(),
  }));
}

export async function pgListVehicles(
  orgId: string,
  companyId?: string,
  options?: ListVehiclesOptions
): Promise<SharedVehicle[]> {
  await pgMigrateAndSeed();
  const rows = await orgData.listVehicles(
    orgDb(),
    orgId,
    companyId,
    Boolean(options?.includeArchived)
  );
  return rows.map((row) => mapVehicleRow(row));
}

function mapVehicleRow(row: Record<string, unknown>): SharedVehicle {
  return {
    id: String(row.id),
    companyId: String(row.company_id),
    fleetId: row.fleet_id ? String(row.fleet_id) : undefined,
    unitNumber: String(row.unit_number),
    plate: String(row.plate),
    make: String(row.make),
    model: String(row.model),
    year: Number(row.year),
    lastMileage: row.last_mileage == null ? undefined : Number(row.last_mileage),
    archivedAt: row.archived_at
      ? new Date(String(row.archived_at)).toISOString()
      : undefined,
    powertrain: inferPowertrain(
      String(row.make),
      String(row.model),
      typeof row.powertrain === "string" ? row.powertrain : undefined
    ),
    lastOilChangeMileage:
      row.last_oil_change_mileage == null
        ? undefined
        : Number(row.last_oil_change_mileage),
    knownIssue: mapKnownIssue(row.known_issue),
    outOfService: parseOutOfService(row.out_of_service),
    createdAt: new Date(String(row.created_at)).toISOString(),
  };
}

function mapKnownIssue(value: unknown): VehicleKnownIssue | undefined {
  if (!value || typeof value !== "object") return undefined;
  const issue = value as Partial<VehicleKnownIssue>;
  const text = typeof issue.text === "string" ? issue.text.trim() : "";
  if (!text) return undefined;
  return {
    text: text.slice(0, 1000),
    isOpen: Boolean(issue.isOpen),
    updatedAt:
      typeof issue.updatedAt === "string" && issue.updatedAt
        ? issue.updatedAt
        : new Date(0).toISOString(),
    updatedBy: typeof issue.updatedBy === "string" ? issue.updatedBy : undefined,
    updatedByName:
      typeof issue.updatedByName === "string" ? issue.updatedByName : undefined,
  };
}

export async function pgGetVehicle(orgId: string, id: string): Promise<SharedVehicle | undefined> {
  await pgMigrateAndSeed();
  const row = await orgData.getVehicle(orgDb(), orgId, id);
  if (!row) return undefined;
  return mapVehicleRow(row);
}

export async function pgFindVehicleByPlate(
  orgId: string,
  companyId: string,
  plate: string
): Promise<SharedVehicle | undefined> {
  await pgMigrateAndSeed();
  const wanted = normalizePlate(plate);
  const rows = await orgData.vehiclesForFleet(orgDb(), orgId, companyId);
  const row = rows.find(
    (item) =>
      normalizePlate(String(item.plate)) === wanted ||
      normalizePlate(String(item.unit_number)) === wanted
  );
  return row ? mapVehicleRow(row) : undefined;
}

export async function pgUpsertVehicle(
  orgId: string,
  input: UpsertVehicleInput
): Promise<SharedVehicle> {
  await pgMigrateAndSeed();
  const plateKey = normalizePlate(input.plate);
  const plate = displayPlate(input.plate);
  const existing = await pgFindVehicleByPlate(orgId, input.companyId, plateKey);
  let fleetId = input.fleetId || existing?.fleetId;
  if (input.fleetId) {
    await orgData.assertFleetRecord(orgDb(), orgId, input.fleetId, input.companyId);
    fleetId = input.fleetId;
  } else if (!fleetId) {
    const fleets = await orgData.listFleets(orgDb(), orgId, false);
    const matches = fleets.filter((row) => String(row.company_id) === input.companyId);
    if (matches.length === 1) fleetId = String(matches[0].id);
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
  await orgData.upsertVehicle(orgDb(), orgId, {
    id: vehicle.id,
    companyId: vehicle.companyId,
    unitNumber: vehicle.unitNumber,
    plate: vehicle.plate,
    make: vehicle.make,
    model: vehicle.model,
    year: vehicle.year,
    lastMileage: vehicle.lastMileage ?? null,
    createdAt: vehicle.createdAt,
    powertrain: vehicle.powertrain ?? "gas",
    fleetId: fleetId ?? null,
  });
  return vehicle;
}

function mapFleetRow(row: Record<string, unknown>): SharedFleet {
  return {
    id: String(row.id),
    companyId: String(row.company_id),
    name: String(row.name),
    type: String(row.type),
    archivedAt: row.archived_at
      ? new Date(String(row.archived_at)).toISOString()
      : undefined,
    createdAt: new Date(String(row.created_at)).toISOString(),
  };
}

export async function pgListFleets(
  orgId: string,
  includeArchived = false
): Promise<SharedFleet[]> {
  await pgMigrateAndSeed();
  const rows = await orgData.listFleets(orgDb(), orgId, includeArchived);
  return rows.map((row) => mapFleetRow(row));
}

export async function pgInsertFleet(
  orgId: string,
  fleet: {
    id: string;
    companyId: string;
    name: string;
    type: string;
    createdAt: string;
  }
): Promise<SharedFleet> {
  await pgMigrateAndSeed();
  const row = await orgData.insertFleet(orgDb(), orgId, fleet);
  return mapFleetRow(row);
}

export async function pgUpdateFleet(
  orgId: string,
  id: string,
  patch: { name?: string; archived?: boolean }
): Promise<SharedFleet | undefined> {
  await pgMigrateAndSeed();
  const existing = await orgData.getFleet(orgDb(), orgId, id);
  if (!existing) return undefined;
  if (patch.name) await orgData.renameFleet(orgDb(), orgId, id, patch.name);
  if (typeof patch.archived === "boolean") {
    await orgData.setFleetArchivedAt(
      orgDb(),
      orgId,
      id,
      patch.archived ? new Date().toISOString() : null
    );
  }
  const row = await orgData.getFleet(orgDb(), orgId, id);
  return row ? mapFleetRow(row) : undefined;
}

export async function pgDeleteFleet(orgId: string, id: string): Promise<boolean> {
  await pgMigrateAndSeed();
  return orgData.deleteFleet(orgDb(), orgId, id);
}

export async function pgSetVehicleArchived(
  orgId: string,
  id: string,
  archived: boolean
): Promise<SharedVehicle | undefined> {
  await pgMigrateAndSeed();
  const existing = await pgGetVehicle(orgId, id);
  if (!existing) return undefined;
  const archivedAt = archived ? new Date().toISOString() : null;
  await orgData.setVehicleArchivedAt(orgDb(), orgId, id, archivedAt);
  return {
    ...existing,
    archivedAt: archivedAt ?? undefined,
  };
}

export async function pgSetVehiclePowertrain(
  orgId: string,
  id: string,
  powertrain: "gas" | "ev"
): Promise<SharedVehicle | undefined> {
  await pgMigrateAndSeed();
  const existing = await pgGetVehicle(orgId, id);
  if (!existing) return undefined;
  await orgData.setVehiclePowertrainRow(orgDb(), orgId, id, powertrain);
  return {
    ...existing,
    powertrain,
  };
}

export async function pgSetVehicleOutOfService(
  orgId: string,
  id: string,
  value: VehicleOutOfService | null
): Promise<SharedVehicle | undefined> {
  await pgMigrateAndSeed();
  const ok = await orgData.setVehicleOutOfServiceRow(orgDb(), orgId, id, value ? JSON.stringify(value) : null);
  return ok ? pgGetVehicle(orgId, id) : undefined;
}

export async function pgSetVehicleService(
  orgId: string,
  id: string,
  patch: {
    knownIssue?: VehicleKnownIssue | null;
    lastOilChangeMileage?: number | null;
  }
): Promise<SharedVehicle | undefined> {
  await pgMigrateAndSeed();
  const existing = await pgGetVehicle(orgId, id);
  if (!existing) return undefined;
  const touchIssue = patch.knownIssue !== undefined;
  const touchOil = patch.lastOilChangeMileage !== undefined;
  const issueJson =
    patch.knownIssue == null ? null : JSON.stringify(patch.knownIssue);
  await orgData.setVehicleServiceRow(orgDb(), orgId, id, {
    touchIssue,
    issueJson,
    touchOil,
    oilMileage: patch.lastOilChangeMileage ?? null,
  });
  return pgGetVehicle(orgId, id);
}

export async function pgListReportPage(
  orgId: string,
  query: {
    includeArchived?: boolean;
    companyId?: string | null;
    vehicleId?: string | null;
    status?: string | null;
    limit: number;
    offset: number;
    vehicleIds?: string[] | null;
  }
): Promise<{ reports: CheckoutReport[]; total: number; flagged: number }> {
  await pgMigrateAndSeed();
  const page = await orgData.listReportPage(orgDb(), orgId, {
    includeArchived: Boolean(query.includeArchived),
    companyId: query.companyId || null,
    vehicleId: query.vehicleId || null,
    status: query.status && query.status !== "all" ? query.status : null,
    limit: query.limit,
    offset: query.offset,
    vehicleIds: query.vehicleIds,
  });
  const rows = page.rows as ReportRow[];
  const count = page.counts;
  return {
    reports: rows.map(rowToReport),
    total: Number(count.total ?? 0),
    flagged: Number(count.flagged ?? 0),
  };
}

export async function pgListVehicleReports(
  orgId: string,
  vehicleId: string
): Promise<CheckoutReport[]> {
  await pgMigrateAndSeed();
  const rows = (await orgData.listVehicleReports(orgDb(), orgId, vehicleId)) as ReportRow[];
  return rows.map(rowToReport);
}

export async function pgListReports(orgId: string): Promise<CheckoutReport[]> {
  await pgMigrateAndSeed();
  const rows = (await orgData.listReports(orgDb(), orgId)) as ReportRow[];
  return rows.map(rowToReport);
}

export async function pgGetReport(orgId: string, id: string): Promise<CheckoutReport | undefined> {
  await pgMigrateAndSeed();
  const row = await orgData.getReport(orgDb(), orgId, id);
  return row ? rowToReport(row as ReportRow) : undefined;
}

export async function pgMarkReportSent(
  orgId: string,
  id: string,
  sentAt: string
): Promise<string | undefined> {
  await pgMigrateAndSeed();
  const row = await orgData.markReportSent(orgDb(), orgId, id, sentAt);
  const value = row?.sent_at;
  return value ? new Date(String(value)).toISOString() : undefined;
}

export async function pgListReportsForDriver(
  orgId: string,
  driverName: string,
  driverUserId?: string | null
): Promise<CheckoutReport[]> {
  await pgMigrateAndSeed();
  const rows = (await orgData.listReportsForDriver(
    orgDb(),
    orgId,
    driverName,
    driverUserId
  )) as ReportRow[];
  return rows.map(rowToReport);
}

export async function pgMergeReportPhotos(
  orgId: string,
  id: string,
  photos: VehiclePhoto[]
): Promise<boolean> {
  await pgMigrateAndSeed();
  return orgData.mergeReportPhotos(orgDb(), orgId, id, JSON.stringify(photos));
}

export async function pgUpdateReportPhotoResult(
  orgId: string,
  report: CheckoutReport
): Promise<void> {
  await pgMigrateAndSeed();
  await orgData.updateReportPhotoResult(orgDb(), orgId, {
    id: report.id,
    status: report.status,
    reviewStatus: report.reviewStatus,
    flagged: report.flagged,
    inspectionFormJson: JSON.stringify(report.inspectionForm ?? null),
  });
}

export async function pgListUnsentReportIds(
  orgId: string,
  olderThan: string,
  newerThan: string,
  limit: number,
  noSlackNewerThan?: string
): Promise<string[]> {
  await pgMigrateAndSeed();
  return orgData.listUnsentReportIds(orgDb(), orgId, olderThan, newerThan, limit, noSlackNewerThan);
}

/** Read-only: recent checks for the office stuck-checks page. */
export async function pgListRecentReportsForStuck(orgId: string, since: string): Promise<CheckoutReport[]> {
  await pgMigrateAndSeed();
  const rows = (await orgData.listRecentReportsForStuck(orgDb(), orgId, since)) as ReportRow[];
  return rows.map(rowToReport);
}

/** Read-only: every unarchived unsent check for the office stuck-checks page. */
export async function pgListUnsentReportsForStuck(orgId: string): Promise<CheckoutReport[]> {
  await pgMigrateAndSeed();
  const rows = (await orgData.listUnsentReportsForStuck(orgDb(), orgId)) as ReportRow[];
  return rows.map(rowToReport);
}

export async function pgListLatestUnarchivedReportsByVehicle(
  orgId: string
): Promise<Array<{ vehicleId: string; type: CheckoutReport["type"]; driverName: string; completedAt: string; createdAt: string }>> {
  await pgMigrateAndSeed();
  const rows = await orgData.listLatestUnarchivedReportsByVehicle(orgDb(), orgId);
  return rows.map((row) => ({
    vehicleId: String(row.vehicle_id),
    type: row.type === "check_in" ? "check_in" : "check_out",
    driverName: String(row.driver_name ?? ""),
    completedAt: new Date(String(row.completed_at)).toISOString(),
    createdAt: new Date(String(row.created_at)).toISOString(),
  }));
}

export async function pgCountStuckUploads(orgId: string, olderThan: string): Promise<number> {
  await pgMigrateAndSeed();
  return orgData.countStuckUploads(orgDb(), orgId, olderThan);
}

export async function pgListStuckUploads(
  orgId: string,
  olderThan: string
): Promise<Array<{ id: string; unitNumber: string; plate?: string; driverName: string }>> {
  await pgMigrateAndSeed();
  const rows = await orgData.listStuckUploads(orgDb(), orgId, olderThan);
  return rows.map((row) => ({
    id: String(row.id),
    unitNumber: String(row.unit_number ?? ""),
    plate: row.plate ? String(row.plate) : undefined,
    driverName: String(row.driver_name ?? ""),
  }));
}

export async function pgFindReportByIdempotency(
  orgId: string,
  key: string
): Promise<CheckoutReport | undefined> {
  await pgMigrateAndSeed();
  const row = await orgData.getReportByIdempotency(orgDb(), orgId, key);
  return row ? rowToReport(row as ReportRow) : undefined;
}

async function upsertReportRow(orgId: string, report: CheckoutReport): Promise<void> {
  const db = orgDb();
  await orgData.upsertReport(db, orgId, {
    id: report.id,
    companyId: report.companyId,
    vehicleId: report.vehicleId,
    unitNumber: report.unitNumber,
    plate: report.plate ?? null,
    year: report.year,
    make: report.make,
    model: report.model,
    odometer: report.odometer,
    driverName: report.driverName,
    dispatcherName: report.dispatcherName,
    type: report.type,
    status: report.status,
    completedAt: report.completedAt,
    reviewStatus: report.reviewStatus,
    reviewNotes: report.reviewNotes ?? null,
    newDamageNotes: report.newDamageNotes ?? null,
    retakeAnglesJson: JSON.stringify(report.retakeAngles ?? []),
    reviewedAt: report.reviewedAt ?? null,
    reviewedBy: report.reviewedBy ?? null,
    flagged: report.flagged,
    photosJson: JSON.stringify(report.photos),
    createdAt: report.createdAt,
    signatureDataUrl: report.signatureDataUrl ?? null,
    signedAt: report.signedAt ?? null,
    inspectionFormJson: JSON.stringify(report.inspectionForm ?? null),
    idempotencyKey: report.idempotencyKey ?? null,
    sentAt: report.sentAt ?? null,
    driverUserId: report.driverUserId ?? null,
  });
  await orgData.recomputeVehicleMileage(db, orgId, report.vehicleId);
}

export async function pgPutReport(orgId: string, report: CheckoutReport): Promise<CheckoutReport> {
  await pgMigrateAndSeed();
  await upsertReportRow(orgId, report);
  return { ...report, synced: true };
}

export async function pgGetFleetSettings(orgId: string): Promise<FleetSettings> {
  await pgMigrateAndSeed();
  const row = await orgData.getFleetSettings(orgDb(), orgId);
  return {
    allowDriverAddVehicles: Boolean(row?.allow_driver_add_vehicles),
  };
}

export async function pgReadCompanySettings(orgId: string): Promise<unknown> {
  await pgMigrateAndSeed();
  return orgData.readCompanySettings(orgDb(), orgId);
}

export async function pgWriteCompanySettings(
  orgId: string,
  settingsJson: string | null
): Promise<void> {
  await pgMigrateAndSeed();
  await orgData.writeCompanySettings(orgDb(), orgId, settingsJson);
}

export async function pgSetReportArchived(
  orgId: string,
  id: string,
  archived: boolean
): Promise<CheckoutReport | undefined> {
  await pgMigrateAndSeed();
  const archivedAt = archived ? new Date().toISOString() : null;
  await orgData.setReportArchivedAt(orgDb(), orgId, id, archivedAt);
  const report = await pgGetReport(orgId, id);
  if (report) await orgData.recomputeVehicleMileage(orgDb(), orgId, report.vehicleId);
  return report;
}

export async function pgDeleteReport(orgId: string, id: string): Promise<boolean> {
  await pgMigrateAndSeed();
  const existing = await pgGetReport(orgId, id);
  if (!existing) return false;
  return orgData.deleteReport(orgDb(), orgId, id);
}

export async function pgMoveCheckoutReport(
  orgId: string,
  input: {
    reportId: string;
    targetVehicleId: string;
    moveEntryJson: string;
    alertLabel: string;
    digestLabel: string;
  }
): Promise<boolean> {
  await pgMigrateAndSeed();
  const result = await orgData.moveCheckoutReport(orgDb(), orgId, input);
  return result.moved;
}

export async function pgCheckoutSlackThread(
  orgId: string,
  reportId: string
): Promise<{ ts: string; channel?: string } | null> {
  await pgMigrateAndSeed();
  return orgData.checkoutSlackThread(orgDb(), orgId, reportId);
}

type AlertRow = {
  id: string;
  type: SharedOfficeAlert["type"];
  message: string;
  vehicle_id: string;
  vehicle_plate: string;
  actor_name: string;
  report_id: string | null;
  created_at: string;
  read: boolean;
  archived_at: string | null;
  read_at?: string | null;
  read_by?: string | null;
};

function rowToAlert(row: AlertRow): SharedOfficeAlert {
  return {
    id: row.id,
    type: row.type,
    message: row.message,
    vehicleId: row.vehicle_id,
    vehiclePlate: row.vehicle_plate,
    actorName: row.actor_name,
    reportId: row.report_id ?? undefined,
    createdAt: new Date(row.created_at).toISOString(),
    read: Boolean(row.read),
    readAt: row.read_at ? new Date(row.read_at).toISOString() : undefined,
    readBy: row.read_by ?? undefined,
    archivedAt: row.archived_at ? new Date(row.archived_at).toISOString() : undefined,
  };
}

export async function pgListAlerts(orgId: string, includeArchived = false): Promise<SharedOfficeAlert[]> {
  await pgMigrateAndSeed();
  const rows = (await orgData.listAlerts(orgDb(), orgId)) as AlertRow[];
  const alerts = rows.map(rowToAlert);
  if (includeArchived) return alerts;
  return alerts.filter((alert) => !alert.archivedAt);
}

export async function pgInsertAlert(orgId: string, alert: SharedOfficeAlert): Promise<void> {
  await pgMigrateAndSeed();
  await orgData.insertAlert(orgDb(), orgId, {
    id: alert.id,
    type: alert.type,
    message: alert.message,
    vehicleId: alert.vehicleId,
    vehiclePlate: alert.vehiclePlate,
    actorName: alert.actorName,
    reportId: alert.reportId ?? null,
    createdAt: alert.createdAt,
    read: alert.read,
    archivedAt: alert.archivedAt ?? null,
  });
}

export async function pgSetAlertsRead(
  orgId: string,
  ids: string[],
  read: boolean,
  readBy: string | null
): Promise<SharedOfficeAlert[]> {
  await pgMigrateAndSeed();
  const rows = await orgData.setAlertsRead(orgDb(), orgId, ids, read, new Date().toISOString(), readBy);
  return (rows as AlertRow[]).map(rowToAlert);
}

export async function pgSetAlertArchived(
  orgId: string,
  id: string,
  archived: boolean
): Promise<SharedOfficeAlert | undefined> {
  await pgMigrateAndSeed();
  const archivedAt = archived ? new Date().toISOString() : null;
  const row = await orgData.setAlertArchivedAt(orgDb(), orgId, id, archivedAt);
  return row ? rowToAlert(row as AlertRow) : undefined;
}

export async function pgDeleteAlert(orgId: string, id: string): Promise<boolean> {
  await pgMigrateAndSeed();
  return orgData.deleteAlert(orgDb(), orgId, id);
}

type UserRow = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
  created_at: string;
};

function rowToUser(row: UserRow): SharedAppUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    active: Boolean(row.active),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function pgListUsers(orgId: string): Promise<SharedAppUser[]> {
  await pgMigrateAndSeed();
  const rows = (await orgData.listUsers(orgDb(), orgId)) as UserRow[];
  return rows.map(rowToUser);
}

export async function pgInsertUser(orgId: string, user: SharedAppUser): Promise<SharedAppUser> {
  await pgMigrateAndSeed();
  await orgData.insertUser(orgDb(), orgId, user);
  return user;
}

export async function pgUpdateUser(
  orgId: string,
  id: string,
  patch: Partial<Pick<SharedAppUser, "name" | "email" | "role" | "active">>
): Promise<SharedAppUser | undefined> {
  await pgMigrateAndSeed();
  const row = await orgData.getUser(orgDb(), orgId, id);
  if (!row) return undefined;
  const current = rowToUser(row as UserRow);
  const next: SharedAppUser = {
    ...current,
    name: patch.name?.trim() || current.name,
    email: patch.email?.trim().toLowerCase() || current.email,
    role: patch.role || current.role,
    active: typeof patch.active === "boolean" ? patch.active : current.active,
  };
  await orgData.updateUser(orgDb(), orgId, id, next);
  return next;
}

export async function pgSetFleetSettings(
  orgId: string,
  patch: Partial<FleetSettings>
): Promise<FleetSettings> {
  await pgMigrateAndSeed();
  const current = await pgGetFleetSettings(orgId);
  const next: FleetSettings = {
    ...DEFAULT_FLEET_SETTINGS,
    ...current,
    ...patch,
  };
  await orgData.setFleetSettings(orgDb(), orgId, next.allowDriverAddVehicles);
  return next;
}
