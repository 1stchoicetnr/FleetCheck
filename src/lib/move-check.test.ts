import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { baselineHeld } from "./capture-note.ts";
import { beforeAfterPairs } from "./damage-before-after.ts";
import { parseKnownDamageList } from "./known-damage.ts";
import {
  buildUnitMoveEntry,
  clearUnitFlags,
  decideMove,
  mayOpenMove,
  mileageGapLabel,
  moveConfirmText,
  rankMoveUnits,
  slackMoveReply,
  type MoveScope,
} from "./move-check.ts";
import { onFileDamage } from "./on-file-damage.ts";
import { lastCleanPhoto } from "./photo-check.ts";
import { earlierReports } from "./report-priors.ts";
import { moveCheckoutReport, type OrgDb } from "./server/org-data.ts";
import type { CheckoutInspectionForm } from "./inspection-form.ts";

const officeScope = (fleetIds: string[]): MoveScope => ({
  assignedFleetIds: fleetIds,
  assignedCompanyIds: ["rad"],
});
const allFleets: MoveScope = { assignedFleetIds: null, assignedCompanyIds: null };

test("office, manager, and owner of the fleet may move a check; drivers and other fleets may not", () => {
  const base = {
    sourceFound: true,
    targetFound: true,
    sameVehicle: false,
    targetArchived: false,
    sourceFleetId: "rad",
    targetFleetId: "rad",
    sourceCompanyId: "rad",
    targetCompanyId: "rad",
  };
  assert.equal(decideMove({ ...base, role: "driver", ...officeScope(["rad"]) }).ok, false);
  assert.equal(decideMove({ ...base, role: "driver", ...allFleets }).status, 403);
  assert.equal(decideMove({ ...base, role: null, ...allFleets }).status, 403);
  assert.equal(decideMove({ ...base, role: "tech", ...allFleets }).status, 403);
  assert.equal(decideMove({ ...base, role: "office", ...officeScope(["turo"]) }).status, 404);
  assert.equal(
    decideMove({
      ...base,
      role: "office",
      ...officeScope(["rad"]),
      targetFleetId: "turo",
      targetCompanyId: "turo",
    }).status,
    404,
    "a unit outside this person's fleets stays hidden"
  );
  assert.equal(decideMove({ ...base, role: "office", ...officeScope(["rad"]) }).ok, true);
  assert.equal(decideMove({ ...base, role: "manager", ...officeScope(["rad"]) }).ok, true);
  assert.equal(decideMove({ ...base, role: "owner", ...allFleets }).ok, true);
  assert.equal(mayOpenMove({
    role: "office",
    sourceFound: true,
    sourceFleetId: "rad",
    sourceCompanyId: "rad",
    ...officeScope(["rad"]),
  }).ok, true);
  const cross = decideMove({
    ...base,
    role: "owner",
    ...allFleets,
    targetFleetId: "turo",
    targetCompanyId: "turo",
  });
  assert.equal(cross.ok, false);
  if (!cross.ok) assert.equal(cross.error, "That unit is in another fleet.");
  assert.equal(
    decideMove({ ...base, role: "manager", ...officeScope(["rad", "turo"]), targetFleetId: "turo", targetCompanyId: "turo" }).status,
    403
  );
  assert.equal(decideMove({ ...base, role: "office", ...officeScope(["rad"]), sameVehicle: true }).status, 400);
  assert.equal(decideMove({ ...base, role: "office", ...officeScope(["rad"]), targetArchived: true }).status, 400);
  assert.equal(decideMove({ ...base, role: "office", ...officeScope(["rad"]), targetFound: false }).status, 404);
});

test("the picker suggests the closest mileage and the confirm names both units", () => {
  const units = rankMoveUnits(237_658, "v9", [
    { id: "v9", unitNumber: "#9", plate: "CXB9373", year: 2011, make: "Dodge", model: "Caravan", lastMileage: 156_900 },
    { id: "v5", unitNumber: "05", plate: "ABC123", year: 2014, make: "Toyota", model: "Sienna", lastMileage: 237_043 },
    { id: "v11", unitNumber: "11", plate: "DEF", year: 2016, make: "Ford", model: "Transit", lastMileage: 157_200 },
    { id: "old", unitNumber: "2", plate: "OLD", year: 2008, make: "Ford", model: "Van", lastMileage: 237_600, archivedAt: "2026-01-01" },
    { id: "blank", unitNumber: "7", plate: "NO", year: 2018, make: "Kia", model: "Sedona", lastMileage: null },
  ]);
  assert.equal(units.some((unit) => unit.id === "v9" || unit.id === "old"), false);
  assert.equal(units[0]?.id, "v5");
  assert.equal(units[0]?.suggested, true);
  assert.equal(units[0]?.label, "Unit #5");
  assert.equal(units[0]?.gap, 615);
  assert.equal(mileageGapLabel(615), "615 mi off");
  assert.equal(mileageGapLabel(null), "No odometer on file");
  assert.equal(moveConfirmText("#9", "05"), "Move this check from Unit #9 to Unit #5?");
});

test("override flags clear, the sticker read stays, and Slack stays off unless asked", () => {
  const form = {
    captureNote: {
      unitSticker: { unit: "5", confidence: 0.9, at: "2026-12-02T16:00:00Z" },
      unitOverride: { by: "Ashley", at: "2026-12-02T16:01:00Z" },
      mileageOverride: { by: "Ashley", at: "2026-12-02T16:02:00Z" },
    },
  } as CheckoutInspectionForm;
  assert.equal(baselineHeld({ inspectionForm: form }), true);
  const cleared = clearUnitFlags(form);
  assert.equal(baselineHeld({ inspectionForm: cleared }), false);
  assert.equal(cleared?.captureNote?.unitSticker?.unit, "5");
  assert.equal(cleared?.captureNote?.unitOverride, undefined);
  assert.equal(cleared?.captureNote?.mileageOverride, undefined);
  assert.equal(clearUnitFlags({ captureNote: { unitOverride: { by: "A", at: "2026-12-02T16:00:00Z" } } } as CheckoutInspectionForm)?.captureNote, undefined);
  const entry = buildUnitMoveEntry({
    at: "2026-12-08T01:00:00Z",
    by: "  Ashley  ",
    byUserId: "",
    fromVehicleId: "v9",
    fromUnitNumber: "#9",
    toVehicleId: "v5",
    toUnitNumber: "05",
    note: "  filed on the wrong van  ",
  });
  assert.equal(entry.by, "Ashley");
  assert.equal(entry.byUserId, undefined);
  assert.equal(entry.note, "filed on the wrong van");
  assert.deepEqual(slackMoveReply({ notify: false, threadTs: "1.2", unitNumber: "05", by: "Ashley" }), {
    post: false,
    reason: "off",
  });
  assert.equal(slackMoveReply({ notify: true, threadTs: "", unitNumber: "05", by: "Ashley" }).post, false);
  const reply = slackMoveReply({ notify: true, threadTs: "170.1", unitNumber: "05", by: "Ashley" });
  assert.deepEqual(reply, { post: true, threadTs: "170.1", text: "Moved to Unit #5 by Ashley" });
});

const SCHEMA = `
  CREATE TABLE vehicles (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    fleet_id TEXT,
    unit_number TEXT NOT NULL,
    plate TEXT NOT NULL,
    year INT NOT NULL,
    make TEXT NOT NULL,
    model TEXT NOT NULL,
    last_mileage INT,
    archived_at TIMESTAMPTZ,
    known_damage JSONB
  );
  CREATE TABLE checkout_reports (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    vehicle_id TEXT NOT NULL,
    unit_number TEXT NOT NULL,
    plate TEXT,
    year INT NOT NULL,
    make TEXT NOT NULL,
    model TEXT NOT NULL,
    odometer INT NOT NULL,
    completed_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    archived_at TIMESTAMPTZ,
    inspection_form JSONB,
    photos JSONB,
    unit_moves JSONB
  );
  CREATE TABLE fleet_alerts (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    type TEXT NOT NULL,
    message TEXT NOT NULL,
    vehicle_id TEXT NOT NULL,
    vehicle_plate TEXT NOT NULL,
    report_id TEXT
  );
  CREATE TABLE repair_digest_items (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    report_id TEXT NOT NULL,
    vehicle_id TEXT NOT NULL,
    unit_label TEXT NOT NULL
  );
  CREATE TABLE slack_deliveries (
    org_id TEXT NOT NULL,
    report_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    body TEXT
  );
`;

function dbOf(pg: PGlite): OrgDb {
  return {
    query: async (text, params) => (await pg.query(text, params)).rows as Record<string, unknown>[],
  };
}

const misfileForm = {
  captureNote: {
    unitSticker: { unit: "5", confidence: 0.91, at: "2026-12-01T16:00:00Z" },
    unitOverride: { by: "Driver", at: "2026-12-01T16:01:00Z" },
    mileageOverride: { by: "Ashley", at: "2026-12-01T16:02:00Z" },
  },
};

const misfilePhotos = [
  {
    angle: "front",
    dataUrl: "front-bytes",
    flaggedDamage: true,
    damageNote: "Bumper damage",
    knownDamageId: "kd-misfile",
    photoCheck: { changed: true, summary: "new scuff", againstReportId: "real5", at: "2026-12-01T18:00:00Z" },
  },
  { angle: "rear", dataUrl: "rear-bytes" },
];

async function seed(pg: PGlite) {
  await pg.exec(SCHEMA);
  await pg.query(
    `INSERT INTO vehicles
      (id, org_id, company_id, fleet_id, unit_number, plate, year, make, model, last_mileage, known_damage)
     VALUES
      ('v9', 'org-1', 'rad', 'rad', '#9', 'CXB9373', 2011, 'Dodge', 'Caravan', 237658, $1::jsonb),
      ('v5', 'org-1', 'rad', 'rad', '05', 'ABC123', 2014, 'Toyota', 'Sienna', 237800, $2::jsonb),
      ('v11', 'org-1', 'rad', 'rad', '11', 'EEE', 2016, 'Ford', 'Transit', 157200, '[]'::jsonb),
      ('other-fleet', 'org-1', 'turo', 'turo', '3', 'TUR', 2020, 'Tesla', 'Model 3', 237100, '[]'::jsonb),
      ('v-other-org', 'org-2', 'rad', 'rad', '05', 'XXX', 2014, 'Toyota', 'Sienna', 1, '[]'::jsonb)`,
    [
      JSON.stringify([
        { id: "kd-misfile", sourceReportId: "misfile", angle: "front", description: "Bumper damage", status: "not_fixing", createdAt: "2026-12-01T19:00:00Z", createdBy: "Office" },
        { id: "kd-stay", sourceReportId: "real9", angle: "rear", description: "Old scuff", status: "not_fixing", createdAt: "2026-11-01T19:00:00Z", createdBy: "Office" },
      ]),
      JSON.stringify([
        { id: "kd-5", sourceReportId: "real5", angle: "rear", description: "Known scratch", status: "fix_later", createdAt: "2026-11-02T19:00:00Z", createdBy: "Office" },
      ]),
    ]
  );
  const insertReport = `INSERT INTO checkout_reports
    (id, org_id, company_id, vehicle_id, unit_number, plate, year, make, model, odometer, completed_at, created_at, inspection_form, photos)
    VALUES ($1, $2, 'rad', $3, $4, $5, $6, $7, $8, $9, $10, $10, $11::jsonb, $12::jsonb)`;
  await pg.query(insertReport, ["real9", "org-1", "v9", "#9", "CXB9373", 2011, "Dodge", "Caravan", 156900, "2026-11-01T12:00:00Z", null, JSON.stringify([{ angle: "front", dataUrl: "real9" }])]);
  await pg.query(insertReport, ["other9", "org-1", "v9", "#9", "CXB9373", 2011, "Dodge", "Caravan", 156400, "2026-10-01T12:00:00Z", null, JSON.stringify([{ angle: "front", dataUrl: "other9", photoCheck: { summary: "stay" } }])]);
  await pg.query(insertReport, ["misfile", "org-1", "v9", "#9", "CXB9373", 2011, "Dodge", "Caravan", 237658, "2026-12-01T18:00:00Z", JSON.stringify(misfileForm), JSON.stringify(misfilePhotos)]);
  await pg.query(insertReport, ["real5", "org-1", "v5", "05", "ABC123", 2014, "Toyota", "Sienna", 237000, "2026-11-02T12:00:00Z", null, JSON.stringify([{ angle: "rear", dataUrl: "real5-rear" }])]);
  await pg.query(insertReport, ["later5", "org-1", "v5", "05", "ABC123", 2014, "Toyota", "Sienna", 237800, "2026-12-04T18:00:00Z", null, JSON.stringify([{ angle: "front", dataUrl: "later-front", flaggedDamage: true, damageNote: "New crack" }, { angle: "rear", dataUrl: "later-rear" }])]);
  await pg.query(insertReport, ["org2", "org-2", "v-other-org", "05", "XXX", 2014, "Toyota", "Sienna", 10, "2026-12-01T18:00:00Z", null, "[]"]);
  await pg.query(
    `INSERT INTO fleet_alerts (id, org_id, type, message, vehicle_id, vehicle_plate, report_id) VALUES
      ('misfile:wrong_unit', 'org-1', 'wrong_unit', 'Wrong unit?', 'v9', 'Unit #9', 'misfile'),
      ('misfile:mileage_override', 'org-1', 'wrong_unit', 'Mileage confirmed', 'v9', 'Unit #9', 'misfile'),
      ('misfile:damage', 'org-1', 'damage_reported', 'Bumper', 'v9', 'Unit #9', 'misfile'),
      ('misfile:photo_check', 'org-1', 'photo_check', 'Found by photo check', 'v9', 'Unit #9', 'misfile'),
      ('other9:damage', 'org-1', 'damage_reported', 'Stay', 'v9', 'Unit #9', 'other9')`
  );
  await pg.query(
    `INSERT INTO repair_digest_items (id, org_id, report_id, vehicle_id, unit_label) VALUES
      ('digest-misfile', 'org-1', 'misfile', 'v9', '#9 Caravan'),
      ('digest-other', 'org-1', 'other9', 'v9', '#9 Caravan')`
  );
  await pg.query(
    `INSERT INTO slack_deliveries (org_id, report_id, kind, body) VALUES
      ('org-1', 'misfile', 'checkout', $1)`,
    [JSON.stringify({ ts: "170.1", channel: "C123", done: ["pdf"] })]
  );
}

test("one transaction moves exactly one check and its children, clears flags, and keeps lookups on the new unit", async () => {
  const pg = new PGlite();
  await seed(pg);
  const db = dbOf(pg);
  const refused = await moveCheckoutReport(db, "org-1", {
    reportId: "misfile",
    targetVehicleId: "other-fleet",
    moveEntryJson: JSON.stringify([{ at: "nope", by: "X", fromVehicleId: "v9", fromUnitNumber: "#9", toVehicleId: "other-fleet", toUnitNumber: "3" }]),
    alertLabel: "nope",
    digestLabel: "nope",
  });
  assert.equal(refused.moved, false);
  const still = await pg.query<{ vehicle_id: string }>("SELECT vehicle_id FROM checkout_reports WHERE id = 'misfile'");
  assert.equal(still.rows[0]?.vehicle_id, "v9");
  assert.equal((await pg.query("SELECT last_mileage FROM vehicles WHERE id = 'v9'")).rows[0]?.last_mileage, 237658);

  const moved = await moveCheckoutReport(db, "org-1", {
    reportId: "misfile",
    targetVehicleId: "v5",
    moveEntryJson: JSON.stringify([
      {
        at: "2026-12-08T01:00:00Z",
        by: "Ashley",
        byUserId: "user-ashley",
        fromVehicleId: "v9",
        fromUnitNumber: "#9",
        toVehicleId: "v5",
        toUnitNumber: "05",
        note: "driver picked 9",
      },
    ]),
    alertLabel: "Unit 05 · ABC123",
    digestLabel: "#5 Sienna",
  });
  assert.equal(moved.moved, true);

  const reports = await pg.query<{
    id: string;
    vehicle_id: string;
    unit_number: string;
    plate: string;
    year: number;
    make: string;
    model: string;
    odometer: number;
    inspection_form: CheckoutInspectionForm | null;
    photos: typeof misfilePhotos;
    unit_moves: Array<{ by: string; note?: string; fromUnitNumber: string; toUnitNumber: string }>;
    completed_at: string;
    driver_name?: string;
  }>("SELECT * FROM checkout_reports ORDER BY id");
  const byId = new Map(reports.rows.map((row) => [row.id, row]));
  const misfile = byId.get("misfile");
  assert.ok(misfile);
  assert.equal(misfile.vehicle_id, "v5");
  assert.equal(misfile.unit_number, "05");
  assert.equal(misfile.plate, "ABC123");
  assert.equal(misfile.year, 2014);
  assert.equal(misfile.make, "Toyota");
  assert.equal(misfile.model, "Sienna");
  assert.equal(misfile.odometer, 237658);
  assert.equal(byId.get("real9")?.vehicle_id, "v9");
  assert.equal(byId.get("other9")?.vehicle_id, "v9");
  assert.equal(byId.get("later5")?.vehicle_id, "v5");
  assert.equal(byId.get("org2")?.vehicle_id, "v-other-org");
  assert.equal(reports.rows.filter((row) => row.id === "misfile").length, 1);
  assert.equal(misfile.inspection_form?.captureNote?.unitOverride, undefined);
  assert.equal(misfile.inspection_form?.captureNote?.mileageOverride, undefined);
  assert.equal(misfile.inspection_form?.captureNote?.unitSticker?.unit, "5");
  assert.equal(baselineHeld({ inspectionForm: misfile.inspection_form }), false);
  assert.equal(misfile.unit_moves?.[0]?.by, "Ashley");
  assert.equal(misfile.unit_moves?.[0]?.note, "driver picked 9");
  assert.equal(misfile.unit_moves?.[0]?.fromUnitNumber, "#9");
  assert.equal(misfile.unit_moves?.[0]?.toUnitNumber, "05");
  assert.equal(misfile.photos[0]?.photoCheck?.summary, "new scuff");
  assert.equal(byId.get("other9")?.photos[0]?.photoCheck?.summary, "stay");

  const alerts = await pg.query<{ id: string; vehicle_id: string; vehicle_plate: string; type: string }>(
    "SELECT id, vehicle_id, vehicle_plate, type FROM fleet_alerts ORDER BY id"
  );
  const alertIds = alerts.rows.map((row) => row.id);
  assert.equal(alertIds.includes("misfile:wrong_unit"), false);
  assert.equal(alertIds.includes("misfile:mileage_override"), false);
  const damage = alerts.rows.find((row) => row.id === "misfile:damage");
  const photoAlert = alerts.rows.find((row) => row.id === "misfile:photo_check");
  assert.equal(damage?.vehicle_id, "v5");
  assert.equal(damage?.vehicle_plate, "Unit 05 · ABC123");
  assert.equal(photoAlert?.vehicle_id, "v5");
  const stayed = alerts.rows.find((row) => row.id === "other9:damage");
  assert.equal(stayed?.vehicle_id, "v9");

  const digests = await pg.query<{ id: string; vehicle_id: string; unit_label: string }>(
    "SELECT id, vehicle_id, unit_label FROM repair_digest_items ORDER BY id"
  );
  assert.deepEqual(
    digests.rows.find((row) => row.id === "digest-misfile"),
    { id: "digest-misfile", vehicle_id: "v5", unit_label: "#5 Sienna" }
  );
  assert.equal(digests.rows.find((row) => row.id === "digest-other")?.vehicle_id, "v9");

  const knownRows = await pg.query<{ id: string; known_damage: unknown }>(
    "SELECT id, known_damage FROM vehicles WHERE id IN ('v9', 'v5') ORDER BY id"
  );
  const known9 = parseKnownDamageList(knownRows.rows.find((row) => row.id === "v9")?.known_damage, "v9");
  const known5 = parseKnownDamageList(knownRows.rows.find((row) => row.id === "v5")?.known_damage, "v5");
  assert.deepEqual(known9.map((item) => item.id), ["kd-stay"]);
  assert.equal(known5.some((item) => item.id === "kd-misfile" && item.vehicleId === "v5"), true);
  assert.equal(known5.some((item) => item.id === "kd-5"), true);

  const mileage = await pg.query<{ id: string; last_mileage: number | null }>(
    "SELECT id, last_mileage FROM vehicles WHERE org_id = 'org-1' ORDER BY id"
  );
  const miles = Object.fromEntries(mileage.rows.map((row) => [row.id, row.last_mileage]));
  assert.equal(miles.v9, 156900);
  assert.equal(miles.v5, 237800);
  assert.equal(miles.v11, 157200);
  assert.equal(miles["other-fleet"], 237100);

  const slack = await pg.query<{ body: string }>("SELECT body FROM slack_deliveries WHERE report_id = 'misfile'");
  assert.match(slack.rows[0]?.body ?? "", /"ts":"170.1"/);

  const asCheck = (id: string) => {
    const row = byId.get(id);
    assert.ok(row);
    return {
      id: row.id,
      vehicleId: row.vehicle_id,
      completedAt: new Date(row.completed_at).toISOString(),
      odometer: row.odometer,
      driverName: "Driver",
      inspectionForm: row.inspection_form,
      photos: row.photos ?? [],
    };
  };
  const onFive = [asCheck("real5"), asCheck("misfile"), asCheck("later5")];
  const onNine = [asCheck("real9"), asCheck("other9")];
  const later = asCheck("later5");
  assert.deepEqual(
    earlierReports(onFive, later).map((item) => item.id),
    ["misfile", "real5"]
  );
  assert.equal(earlierReports(onNine, asCheck("real9")).some((item) => item.id === "misfile"), false);
  const pairs = beforeAfterPairs(later, onFive.filter((item) => item.id !== later.id));
  assert.equal(pairs.find((pair) => pair.angle === "front")?.before?.reportId, "misfile");
  assert.equal(lastCleanPhoto(later, onFive, "rear")?.reportId, "misfile");
  const onFileFive = onFileDamage(
    onFive.filter((item) => item.id !== "later5"),
    known5,
    later.completedAt,
    later.odometer
  );
  assert.equal(onFileFive.some((item) => item.sourceReportId === "misfile"), true);
  const onFileNine = onFileDamage(onNine, known9, later.completedAt, 156900);
  assert.equal(onFileNine.some((item) => item.sourceReportId === "misfile"), false);

  await pg.close();
});

test("mileage follows the newest remaining check on each unit", async () => {
  const pg = new PGlite();
  await pg.exec(SCHEMA);
  await pg.query(
    `INSERT INTO vehicles
      (id, org_id, company_id, fleet_id, unit_number, plate, year, make, model, last_mileage)
     VALUES
      ('only', 'org-1', 'rad', 'rad', '#9', 'A', 2011, 'Dodge', 'Caravan', 237658),
      ('dest', 'org-1', 'rad', 'rad', '05', 'B', 2014, 'Toyota', 'Sienna', 237000)`
  );
  await pg.query(
    `INSERT INTO checkout_reports
      (id, org_id, company_id, vehicle_id, unit_number, plate, year, make, model, odometer, completed_at, created_at, photos)
     VALUES
      ('lone', 'org-1', 'rad', 'only', '#9', 'A', 2011, 'Dodge', 'Caravan', 237658, '2026-12-01T18:00:00Z', '2026-12-01T18:00:00Z', '[]'),
      ('older', 'org-1', 'rad', 'dest', '05', 'B', 2014, 'Toyota', 'Sienna', 237000, '2026-11-02T12:00:00Z', '2026-11-02T12:00:00Z', '[]')`
  );
  const db = dbOf(pg);
  const result = await moveCheckoutReport(db, "org-1", {
    reportId: "lone",
    targetVehicleId: "dest",
    moveEntryJson: JSON.stringify([{ at: "2026-12-08T01:00:00Z", by: "Office", fromVehicleId: "only", fromUnitNumber: "#9", toVehicleId: "dest", toUnitNumber: "05" }]),
    alertLabel: "Unit #5",
    digestLabel: "#5",
  });
  assert.equal(result.moved, true);
  const mileage = await pg.query<{ id: string; last_mileage: number | null }>(
    "SELECT id, last_mileage FROM vehicles ORDER BY id"
  );
  assert.equal(mileage.rows.find((row) => row.id === "only")?.last_mileage, null);
  assert.equal(mileage.rows.find((row) => row.id === "dest")?.last_mileage, 237658);
  await pg.close();
});
