import assert from "node:assert/strict";
import test from "node:test";
import {
  ODOMETER_HARD_STOP_MILES,
  ODOMETER_HISTORY_WINDOW_MILES,
  assessMileage,
  mileageLooksLikeMessage,
  mileageOverrideAllowed,
  odometerNearEnough,
  readingIsImpossible,
  referencePhotoForUnit,
  roleMayCorrectOdometer,
} from "./odometer-range.ts";

const unit9 = { id: "v9", unitNumber: "#9", lastMileage: 156_900, fleetId: "rad" };
const unit5 = { id: "v5", unitNumber: "05", lastMileage: 237_043, fleetId: "rad" };
const unit11 = { id: "v11", unitNumber: "11", lastMileage: 157_200, fleetId: "rad" };
const otherFleet = { id: "turo", unitNumber: "3", lastMileage: 237_100, fleetId: "turo" };

test("a first check and a small jump are not a hard stop", () => {
  assert.equal(ODOMETER_HARD_STOP_MILES, 5_000);
  assert.equal(readingIsImpossible(237_658, null), false);
  assert.equal(readingIsImpossible(237_658, undefined), false);
  const first = assessMileage({ entered: 237_658, lastMileage: null, vehicleId: "v9", units: [unit5] });
  assert.equal(first.blocked, false);
  assert.equal(first.warning, null);

  const near = assessMileage({
    entered: 157_400,
    lastMileage: unit9.lastMileage,
    vehicleId: unit9.id,
    units: [unit9, unit5],
  });
  assert.equal(near.blocked, false);
  assert.equal(near.warning, null);

  const warnHigh = assessMileage({
    entered: unit9.lastMileage + 1_001,
    lastMileage: unit9.lastMileage,
    vehicleId: unit9.id,
    units: [unit9],
  });
  assert.equal(warnHigh.blocked, false);
  assert.match(warnHigh.warning || "", /1,000 miles/);

  const warnLow = assessMileage({
    entered: unit9.lastMileage - 100,
    lastMileage: unit9.lastMileage,
    vehicleId: unit9.id,
    units: [unit9],
  });
  assert.equal(warnLow.blocked, false);
  assert.match(warnLow.warning || "", /lower than the last reading/);

  const edge = assessMileage({
    entered: unit9.lastMileage + ODOMETER_HARD_STOP_MILES,
    lastMileage: unit9.lastMileage,
    vehicleId: unit9.id,
    units: [unit5],
  });
  assert.equal(edge.blocked, false);
});

test("a reading more than 5,000 miles off blocks and names the unit it matches", () => {
  const high = assessMileage({
    entered: 237_658,
    lastMileage: unit9.lastMileage,
    vehicleId: unit9.id,
    fleetId: unit9.fleetId,
    units: [unit9, unit5, unit11, otherFleet],
  });
  assert.equal(high.blocked, true);
  assert.equal(high.warning, null);
  assert.equal(high.suggestion?.id, "v5");
  assert.equal(high.suggestion?.label, "Unit #5");
  assert.equal(high.message, mileageLooksLikeMessage("Unit #5"));
  assert.equal(high.message, "That mileage looks like Unit #5. Switch to Unit #5, or fix the reading.");

  const low = assessMileage({
    entered: 156_900,
    lastMileage: 237_658,
    vehicleId: unit5.id,
    fleetId: "rad",
    units: [unit9, unit5, unit11],
  });
  assert.equal(low.blocked, true);
  assert.equal(low.suggestion?.id, "v9");
  assert.match(low.message || "", /Unit #9/);

  const alone = assessMileage({
    entered: 237_658,
    lastMileage: unit9.lastMileage,
    vehicleId: unit9.id,
    fleetId: "rad",
    units: [unit9, otherFleet],
  });
  assert.equal(alone.suggestion, null);
  assert.match(alone.message || "", /156,900/);
  assert.match(alone.message || "", /Fix the reading/);
});

test("office sees the same stop and gets through only with an explicit confirm", () => {
  assert.equal(roleMayCorrectOdometer("driver"), false);
  assert.equal(roleMayCorrectOdometer("management"), true);
  assert.equal(roleMayCorrectOdometer("office"), true);
  const corrected = assessMileage({
    entered: 156_900,
    lastMileage: 237_658,
    vehicleId: unit5.id,
    fleetId: "rad",
    units: [unit5, otherFleet],
  });
  assert.equal(corrected.blocked, true);
  assert.match(corrected.message || "", /far from this unit's last reading|more than 5,000 miles/);
  assert.equal(mileageOverrideAllowed("driver", true), false);
  assert.equal(mileageOverrideAllowed("office", false), false);
  assert.equal(mileageOverrideAllowed("manager", true), true);
  assert.equal(mileageOverrideAllowed("owner", true), true);
  assert.equal(mileageOverrideAllowed("management", true), true);
});

test("history keeps a check within 3,000 miles and skips one farther away", () => {
  assert.equal(ODOMETER_HISTORY_WINDOW_MILES, 3_000);
  assert.equal(odometerNearEnough(156_900, 159_900), true);
  assert.equal(odometerNearEnough(156_900, 159_901), false);
  assert.equal(odometerNearEnough(156_900, undefined), true);
  assert.equal(odometerNearEnough(undefined, 237_658), true);
});

test("the reference photo is the newest close front photo, not a misfiled check", () => {
  const photo = referencePhotoForUnit(
    [
      {
        id: "misfile",
        completedAt: "2026-12-01T13:51:00Z",
        odometer: 237_658,
        photos: [{ angle: "front", dataUrl: "/api/checkout-reports/misfile/photos/front" }],
      },
      {
        id: "real",
        completedAt: "2026-11-20T16:00:00Z",
        odometer: 156_400,
        photos: [{ angle: "front", dataUrl: "/api/checkout-reports/real/photos/front" }],
      },
    ],
    156_900
  );
  assert.equal(photo?.reportId, "real");
  assert.equal(referencePhotoForUnit([], 156_900), undefined);
});
