import assert from "node:assert/strict";
import test from "node:test";
import { earlierReports } from "./report-priors.ts";

const earlier = {
  id: "checkout-418",
  completedAt: "2026-10-19T23:18:34.507Z",
};
const later = {
  id: "checkin-421",
  completedAt: "2026-10-19T23:21:00.017Z",
};

test("a later report is not a prior of an earlier one", () => {
  const priors = earlierReports([later], earlier, 2);
  assert.deepEqual(priors, []);
});

test("an earlier report is the prior of a later one", () => {
  const priors = earlierReports([earlier, later], later, 2);
  assert.deepEqual(
    priors.map((report) => report.id),
    ["checkout-418"]
  );
});

test("a same-unit check more than 3,000 miles off is not a prior", () => {
  const current = { id: "today", completedAt: "2026-12-02T16:00:00.000Z", odometer: 156_900 };
  const misfile = { id: "misfile", completedAt: "2026-12-01T13:51:00.000Z", odometer: 237_658 };
  const real = { id: "real", completedAt: "2026-11-20T16:00:00.000Z", odometer: 156_400 };
  const priors = earlierReports([misfile, real], current, 2);
  assert.deepEqual(
    priors.map((report) => report.id),
    ["real"]
  );
});

test("priors are newest-first and exclude the current report", () => {
  const oldest = { id: "old", completedAt: "2026-10-18T12:00:00.000Z" };
  const priors = earlierReports([later, oldest, earlier], later, 2);
  assert.deepEqual(
    priors.map((report) => report.id),
    ["checkout-418", "old"]
  );
});
