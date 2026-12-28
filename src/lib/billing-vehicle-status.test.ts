import assert from "node:assert/strict";
import test from "node:test";
import {
  billingCheckoutBlocked,
  billingOutOfServiceMessage,
  hourlyResellerWarning,
  maintenanceNeededMessage,
  matchBillingDriverType,
  MAINTENANCE_NEEDED_WARNING,
} from "./billing-vehicle-status.ts";
import { mergeBillingVehicles } from "./billing-merge-vehicles.ts";
import { findVehicleByBillingUnit, normalizeBillingUnitNumber } from "./billing-unit.ts";

test("out_of_service hard-blocks Check out and still allows Return", () => {
  assert.equal(billingCheckoutBlocked("out_of_service", "check_out"), true);
  assert.equal(billingCheckoutBlocked("out_of_service", "check_in"), false);
  assert.equal(billingCheckoutBlocked("maintenance_needed", "check_out"), false);
  assert.match(billingOutOfServiceMessage("transmission"), /transmission/);
});

test("maintenance_needed shows the amber last-car warning", () => {
  assert.equal(maintenanceNeededMessage(null), MAINTENANCE_NEEDED_WARNING);
  assert.match(maintenanceNeededMessage("needs brakes"), /Last car out — maintenance needed/);
  assert.match(maintenanceNeededMessage("needs brakes"), /needs brakes/);
});

test("hourly drivers picking a reseller_lease unit get a soft WA DOR warning", () => {
  const warning = hourlyResellerWarning({
    driverType: "hourly",
    taxPool: "reseller_lease",
    recommendedUnits: ["2", "3", "8"],
  });
  assert.ok(warning);
  assert.match(warning!, /WA DOR/);
  assert.match(warning!, /2, 3, 8/);
  assert.equal(
    hourlyResellerWarning({
      driverType: "lease",
      taxPool: "reseller_lease",
      recommendedUnits: ["2"],
    }),
    null
  );
  assert.equal(
    hourlyResellerWarning({
      driverType: "hourly",
      taxPool: "tax_paid_company",
      recommendedUnits: ["2"],
    }),
    null
  );
});

test("driver type can be matched from the Billing drivers list", () => {
  const drivers = [
    { id: "a", name: "Ken Taylor", driver_type: "hourly" },
    { id: "b", name: "Ada Lovelace", driver_type: "lease" },
  ];
  assert.equal(matchBillingDriverType("Ken Taylor", undefined, drivers), "hourly");
  assert.equal(matchBillingDriverType("Someone", "b", drivers), "lease");
});

test("unit matching accepts 2, 02, and Unit 02", () => {
  assert.equal(normalizeBillingUnitNumber("Unit 02"), "2");
  assert.equal(normalizeBillingUnitNumber("02"), "2");
  const vehicles = [{ unitNumber: "02" }, { unitNumber: "Unit 8" }];
  assert.equal(findVehicleByBillingUnit(vehicles, "2")?.unitNumber, "02");
  assert.equal(findVehicleByBillingUnit(vehicles, "8")?.unitNumber, "Unit 8");
});

test("live Billing status merges onto FleetCheck units and marks out of service", () => {
  const merged = mergeBillingVehicles(
    [{ unitNumber: "02", plate: "", model: "Sienna" }],
    [
      {
        unit_number: "2",
        service_status: "out_of_service",
        status_reason: "transmission",
        tax_pool: "reseller_lease",
        last_odometer: 12000,
        last_checked_at: "2026-12-20T18:00:00.000Z",
        checked_out_by: "Ken Taylor",
        plate: "RC-0002",
      },
    ]
  );
  assert.equal(merged[0]?.billingServiceStatus, "out_of_service");
  assert.equal(merged[0]?.outOfService?.reason, "transmission");
  assert.equal(merged[0]?.billingTaxPool, "reseller_lease");
  assert.equal(merged[0]?.lastMileage, 12000);
  assert.equal(merged[0]?.plate, "RC-0002");
  assert.equal(merged[0]?.billingCheckedOutBy, "Ken Taylor");
  assert.equal(merged[0]?.billingLastCheckedAt, "2026-12-20T18:00:00.000Z");
});
