import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyStuckChecks,
  formatStuckUploadBanner,
  STUCK_AFTER_MS,
  stuckPageReportSets,
  stuckUploadsFromReports,
  type StuckCandidate,
} from "./stuck-checks.ts";
import { pageOfficeReports } from "./office-list.ts";
import { photoSavedLog } from "./photo-log.ts";
import type { CheckoutReport, PhotoStep } from "./types.ts";

const steps = [
  { angle: "front", label: "Front", required: true },
  { angle: "rear", label: "Rear", required: true },
] as unknown as PhotoStep[];
const now = Date.parse("2026-11-17T23:30:00.000Z");

function check(id: string, extra: Partial<StuckCandidate>): StuckCandidate {
  return {
    id,
    unitNumber: "11",
    plate: "CYR3806",
    driverName: "Ken Taylor",
    companyId: "company-rad-cab",
    createdAt: new Date(now - 3 * 60 * 60 * 1000).toISOString(),
    completedAt: new Date(now - 3 * 60 * 60 * 1000).toISOString(),
    idempotencyKey: "chk-abcdefgh12345",
    photos: [],
    ...extra,
  } as StuckCandidate;
}

test("stuck page lists unsent checks over 30 minutes and checks sent without photos", () => {
  const result = classifyStuckChecks(
    [
      check("unsent-old", {}),
      check("unsent-new", { createdAt: new Date(now - STUCK_AFTER_MS + 1000).toISOString() }),
      check("sent-empty", { sentAt: new Date(now - 60_000).toISOString() }),
      check("sent-full", {
        sentAt: new Date(now - 60_000).toISOString(),
        photos: [
          { angle: "front", dataUrl: "stored", capturedAt: "x" },
          { angle: "rear", dataUrl: "stored", capturedAt: "x" },
        ] as never,
      }),
      check("archived", { archivedAt: new Date(now).toISOString() }),
    ],
    () => steps,
    now
  );
  assert.deepEqual(result.stuck.map((r) => r.id), ["unsent-old"]);
  assert.equal(result.stuck[0].missingPhotos, 2);
  assert.equal(result.stuck[0].hoursWaiting, 3);
  assert.match(result.stuck[0].reason, /Missing 2 photos/);
  assert.deepEqual(result.sentWithoutPhotos.map((r) => r.id), ["sent-empty"]);
  assert.equal(result.sentWithoutPhotos[0].reason, "Sent without 2 required photos");
});

test("stuck page keeps unsent checks older than 14 days and drops older sent-without-photos", () => {
  const oldUnsent = new Date(now - 20 * 24 * 60 * 60 * 1000).toISOString();
  const recentSent = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();
  const oldSent = new Date(now - 20 * 24 * 60 * 60 * 1000).toISOString();
  const sets = stuckPageReportSets(
    [
      check("old-unsent", { createdAt: oldUnsent, completedAt: oldUnsent }),
      check("recent-sent-empty", { createdAt: recentSent, sentAt: recentSent }),
      check("old-sent-empty", { createdAt: oldSent, sentAt: oldSent }),
      check("archived-unsent", { createdAt: oldUnsent, archivedAt: new Date(now).toISOString() }),
    ],
    now
  );
  assert.deepEqual(sets.forStuck.map((row) => row.id), ["old-unsent"]);
  assert.deepEqual(
    sets.forSentWithoutPhotos.map((row) => row.id),
    ["recent-sent-empty"]
  );
  const classified = classifyStuckChecks(sets.forStuck, () => steps, now);
  assert.deepEqual(classified.stuck.map((row) => row.id), ["old-unsent"]);
});

test("office stuck banner is empty when nothing is stuck", () => {
  assert.equal(formatStuckUploadBanner([]), "");
});

test("office stuck banner names the unit and driver for one stuck check", () => {
  assert.equal(
    formatStuckUploadBanner([
      { unitNumber: "12", plate: "RC-0012", driverName: "Ethan Rocha" },
    ]),
    "1 check stuck uploading for more than 30 minutes: Unit 12 · RC-0012 — Ethan Rocha"
  );
});

test("office stuck banner lists each unit and driver, then + N more after three", () => {
  assert.equal(
    formatStuckUploadBanner([
      { unitNumber: "12", driverName: "Ethan Rocha" },
      { unitNumber: "02", driverName: "Joe McCleary" },
    ]),
    "2 checks stuck uploading for more than 30 minutes: Unit 12 — Ethan Rocha; Unit 02 — Joe McCleary"
  );
  assert.equal(
    formatStuckUploadBanner([
      { unitNumber: "12", driverName: "Ethan Rocha" },
      { unitNumber: "02", driverName: "Joe McCleary" },
      { unitNumber: "11", driverName: "Amanda Graves" },
      { unitNumber: "7", driverName: "Ken Taylor" },
      { unitNumber: "3", driverName: "Pat Lee" },
    ]),
    "5 checks stuck uploading for more than 30 minutes: Unit 12 — Ethan Rocha; Unit 02 — Joe McCleary; Unit 11 — Amanda Graves; + 2 more"
  );
});

test("stuck banner details include a check older than the first office page", () => {
  const now = Date.parse("2026-12-27T12:00:00.000Z");
  const stuckCreated = new Date(now - 2 * 60 * 60 * 1000).toISOString();
  const reports: CheckoutReport[] = [
    {
      id: "stuck-old",
      companyId: "company-rad-cab",
      vehicleId: "vehicle-12",
      unitNumber: "12",
      plate: "RC-0012",
      year: 2014,
      make: "Dodge",
      model: "Grand Caravan",
      odometer: 224009,
      driverName: "Ethan Rocha",
      dispatcherName: "Jan",
      type: "check_out",
      photos: [],
      status: "complete",
      completedAt: stuckCreated,
      reviewStatus: "pending",
      flagged: false,
      synced: true,
      createdAt: stuckCreated,
    },
    ...Array.from({ length: 20 }, (_, index) => {
      const createdAt = new Date(now - (index + 1) * 60_000).toISOString();
      return {
        id: `recent-${index}`,
        companyId: "company-rad-cab",
        vehicleId: `vehicle-${index}`,
        unitNumber: String(index + 1),
        year: 2016,
        make: "Chrysler",
        model: "200",
        odometer: 1000,
        driverName: "Recent Driver",
        dispatcherName: "Office",
        type: "check_out" as const,
        photos: [],
        status: "complete" as const,
        completedAt: createdAt,
        reviewStatus: "pending" as const,
        flagged: false,
        synced: true,
        createdAt,
        sentAt: createdAt,
      };
    }),
  ];
  const page = pageOfficeReports(reports, { limit: 20, offset: 0 });
  assert.equal(page.reports.some((row) => row.id === "stuck-old"), false);
  const stuck = stuckUploadsFromReports(reports, now);
  assert.equal(stuck.length, 1);
  assert.equal(stuck[0]?.unitNumber, "12");
  assert.equal(stuck[0]?.driverName, "Ethan Rocha");
  assert.equal(
    formatStuckUploadBanner(stuck),
    "1 check stuck uploading for more than 30 minutes: Unit 12 · RC-0012 — Ethan Rocha"
  );
});

test("office stuck banner falls back when unit or driver is missing", () => {
  assert.equal(
    formatStuckUploadBanner([{ unitNumber: "", driverName: "Ethan Rocha" }]),
    "1 check stuck uploading for more than 30 minutes: Unknown unit — Ethan Rocha"
  );
  assert.equal(
    formatStuckUploadBanner([{ unitNumber: "12", driverName: "  " }]),
    "1 check stuck uploading for more than 30 minutes: Unit 12 — Unknown driver"
  );
  assert.equal(
    formatStuckUploadBanner([{ unitNumber: "", plate: "", driverName: "" }]),
    "1 check stuck uploading for more than 30 minutes: Unknown unit — Unknown driver"
  );
});

test("each saved photo batch logs one line with count, size and time", () => {
  const line = photoSavedLog({
    reportId: "r1",
    userId: "u1",
    office: false,
    photos: [
      { angle: "front", dataUrl: "data:image/jpeg;base64," + "A".repeat(4096) },
      { angle: "rear", dataUrl: "https://blob/x.jpg" },
    ],
    ms: 812.4,
    stored: 2,
    sent: false,
  });
  assert.equal(
    line,
    "[photo-saved] report=r1 user=u1 by=driver count=2 angles=front,rear kb=3 ms=812 stored=2 sent=no"
  );
});
