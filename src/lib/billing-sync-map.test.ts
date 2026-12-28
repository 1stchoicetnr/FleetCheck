import assert from "node:assert/strict";
import test from "node:test";
import { mapReportToBillingRecord, billingSyncConfigured } from "./billing-sync-map.ts";
import type { CheckoutReport } from "./types.ts";

function report(overrides: Partial<CheckoutReport> = {}): CheckoutReport {
  return {
    id: "cr-100",
    companyId: "company-rad-cab",
    vehicleId: "v2",
    unitNumber: "Unit 02",
    plate: "RC-0002",
    year: 2018,
    make: "Toyota",
    model: "Sienna",
    odometer: 12345,
    driverName: "Ken Taylor",
    dispatcherName: "Pat",
    type: "check_out",
    photos: [
      {
        angle: "odometer_fuel",
        dataUrl: "stored",
        capturedAt: "2026-12-27T12:00:00.000Z",
      },
    ],
    status: "complete",
    completedAt: "2026-12-27T12:00:00.000Z",
    reviewStatus: "pending",
    flagged: false,
    synced: true,
    createdAt: "2026-12-27T12:00:00.000Z",
    inspectionForm: {
      fuelGauge: "half",
      additionalComments: "clean",
    },
    ...overrides,
  };
}

test("check_out maps to start_of_shift with a normalized unit_number", () => {
  const record = mapReportToBillingRecord(report(), "https://fleet-check-eight.vercel.app");
  assert.equal(record.report_id, "cr-100");
  assert.equal(record.type, "start_of_shift");
  assert.equal(record.unit_number, "2");
  assert.equal(record.unit_raw, "Unit 02");
  assert.equal(record.driver, "Ken Taylor");
  assert.equal(record.dispatcher, "Pat");
  assert.equal(record.odometer, 12345);
  assert.equal(record.result, "PASS");
  assert.equal(record.pdf, "https://fleet-check-eight.vercel.app/api/checkout-reports/cr-100/pdf");
  assert.equal(record.photos[0]?.url.startsWith("https://fleet-check-eight.vercel.app/api/checkout-reports/"), true);
  assert.equal(record.notes, "clean");
});

test("Return maps to end_of_shift and omits an empty dispatcher", () => {
  const record = mapReportToBillingRecord(
    report({ type: "check_in", dispatcherName: "" }),
    "https://fleet-check-eight.vercel.app"
  );
  assert.equal(record.type, "end_of_shift");
  assert.equal(record.dispatcher, null);
});

test("the same report_id is reused so Billing upserts stay idempotent", () => {
  const first = mapReportToBillingRecord(report(), "https://fleet.example.test");
  const second = mapReportToBillingRecord(report({ odometer: 12350 }), "https://fleet.example.test");
  assert.equal(first.report_id, second.report_id);
  assert.equal(second.odometer, 12350);
});

test("damage, check issues, and odometer mismatch are flagged", () => {
  const record = mapReportToBillingRecord(
    report({
      flagged: true,
      photos: [
        {
          angle: "front",
          dataUrl: "stored",
          capturedAt: "2026-12-27T12:00:00.000Z",
          flaggedDamage: true,
          qualityNote: "Odometer check: dash 12 vs typed 20",
        },
      ],
      inspectionForm: {
        trafficLight: "yellow",
        additionalComments: "scratch",
      },
    }),
    "https://fleet.example.test"
  );
  assert.equal(record.damage, true);
  assert.equal(record.check_issue, true);
  assert.equal(record.odometer_mismatch, true);
  assert.equal(record.result, "FAIL");
});

test("sync stays off when SYNC_API_KEY is unset", () => {
  assert.equal(billingSyncConfigured(undefined), false);
  assert.equal(billingSyncConfigured(""), false);
  assert.equal(billingSyncConfigured("  "), false);
  assert.equal(billingSyncConfigured("present"), true);
});
