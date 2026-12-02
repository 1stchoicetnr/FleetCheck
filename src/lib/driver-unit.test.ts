import assert from "node:assert/strict";
import test from "node:test";
import { driverUnitLabel, driverUnitWithPlate, unitConfirmPrompt } from "./driver-unit.ts";

test("driver unit labels use one format and do not change the stored number", () => {
  assert.equal(driverUnitLabel("05"), "Unit #5");
  assert.equal(driverUnitLabel("8"), "Unit #8");
  assert.equal(driverUnitLabel("#9"), "Unit #9");
  assert.equal(driverUnitLabel("Unit #9"), "Unit #9");
  assert.equal(driverUnitLabel("09"), "Unit #9");
  assert.equal(driverUnitLabel("T1"), "Unit T1");
  assert.equal(driverUnitLabel(""), "Unknown unit");
  assert.equal(driverUnitWithPlate("12", "RAD12"), "Unit #12 · RAD12");
  assert.equal(driverUnitWithPlate("CXB9373", "CXB9373"), "Unit CXB9373");
});

test("the confirm step names the car, the unit, and the plate", () => {
  assert.equal(
    unitConfirmPrompt({
      year: 2011,
      make: "Dodge",
      model: "Caravan",
      unitNumber: "#9",
      plate: "CXB9373",
    }),
    "You picked: 2011 Dodge Caravan · Unit #9 · plate CXB9373. Is this the car in front of you?"
  );
});
