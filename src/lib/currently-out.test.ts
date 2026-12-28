import assert from "node:assert/strict";
import test from "node:test";
import {
  applyCurrentlyOutToVehicles,
  currentlyOutLine,
  currentlyOutStatus,
  latestReportsByVehicle,
  vehiclesForReturnList,
} from "./currently-out.ts";

test("latest unarchived check-out means the unit is currently out", () => {
  const latest = latestReportsByVehicle([
    {
      vehicleId: "v11",
      type: "check_out",
      driverName: "Nathan Hutchinson",
      completedAt: "2026-12-11T01:35:00.000Z",
      createdAt: "2026-12-11T01:35:00.000Z",
    },
    {
      vehicleId: "v11",
      type: "check_in",
      driverName: "Earlier Driver",
      completedAt: "2026-12-01T01:00:00.000Z",
      archivedAt: "2026-12-02T00:00:00.000Z",
    },
  ]);
  const status = currentlyOutStatus(latest.get("v11"));
  assert.equal(status.currentlyOut, true);
  assert.equal(status.checkedOutBy, "Nathan Hutchinson");
  assert.equal(status.checkedOutAt, "2026-12-11T01:35:00.000Z");
});

test("a later return puts the unit back in even if Billing still names a driver", () => {
  const status = currentlyOutStatus(
    {
      vehicleId: "v11",
      type: "check_in",
      driverName: "Nathan Hutchinson",
      completedAt: "2026-12-24T09:34:00.000Z",
    },
    { checkedOutBy: "Nathan Hutchinson", lastCheckedAt: "2026-12-11T01:35:00.000Z" }
  );
  assert.equal(status.currentlyOut, false);
  assert.equal(status.checkedOutBy, undefined);
});

test("Billing checked_out_by fills in when Inspekt has no report for the unit", () => {
  const status = currentlyOutStatus(undefined, {
    checkedOutBy: "Ken Taylor",
    lastCheckedAt: "2026-12-20T18:00:00.000Z",
  });
  assert.equal(status.currentlyOut, true);
  assert.equal(status.checkedOutBy, "Ken Taylor");
  assert.equal(status.checkedOutAt, "2026-12-20T18:00:00.000Z");
});

test("Return defaults to currently out units and can show every unit", () => {
  const vehicles = applyCurrentlyOutToVehicles(
    [
      { id: "v11", billingCheckedOutBy: undefined },
      { id: "v12" },
      { id: "v18" },
    ],
    latestReportsByVehicle([
      {
        vehicleId: "v11",
        type: "check_out",
        driverName: "Nathan Hutchinson",
        completedAt: "2026-12-11T01:35:00.000Z",
      },
      {
        vehicleId: "v12",
        type: "check_in",
        driverName: "Ethan Rocha",
        completedAt: "2026-12-27T12:00:00.000Z",
      },
    ])
  );
  assert.deepEqual(
    vehiclesForReturnList(vehicles, false).map((vehicle) => vehicle.id),
    ["v11"]
  );
  assert.deepEqual(
    vehiclesForReturnList(vehicles, true).map((vehicle) => vehicle.id),
    ["v11", "v12", "v18"]
  );
  assert.match(currentlyOutLine(vehicles[0]!) ?? "", /Out with Nathan Hutchinson/);
  assert.equal(vehicles[1]?.currentlyOut, false);
  assert.equal(vehicles[2]?.currentlyOut, false);
});
