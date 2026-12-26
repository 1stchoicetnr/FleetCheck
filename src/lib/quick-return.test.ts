import assert from "node:assert/strict";
import test from "node:test";
import {
  checkoutTypeLabel,
  dispatcherRequiredFor,
  isQuickReturn,
  photoStepsForCheck,
  precheckRequiredFor,
  QUICK_RETURN_DASH_ANGLE,
  quickReturnFuelError,
  quickReturnInspectionForm,
  signatureRequiredFor,
} from "./quick-return.ts";
import type { PhotoStep } from "./types.ts";

const steps: PhotoStep[] = [
  {
    angle: "odometer_fuel",
    label: "Odometer & Fuel",
    instruction: "",
    icon: "",
    category: "interior",
    required: true,
  },
  {
    angle: "front",
    label: "Front",
    instruction: "",
    icon: "",
    category: "exterior",
    required: true,
  },
  {
    angle: "rear",
    label: "Rear",
    instruction: "",
    icon: "",
    category: "exterior",
    required: true,
  },
];

test("check_in is a Quick Return and check_out stays a checkout", () => {
  assert.equal(isQuickReturn("check_in"), true);
  assert.equal(isQuickReturn("check_out"), false);
  assert.equal(checkoutTypeLabel("check_in"), "Return");
  assert.equal(checkoutTypeLabel("check_out"), "Check out");
  assert.equal(dispatcherRequiredFor("check_in"), false);
  assert.equal(dispatcherRequiredFor("check_out"), true);
  assert.equal(signatureRequiredFor("check_in"), false);
  assert.equal(precheckRequiredFor("check_in"), false);
});

test("a Return only requires the dash photo; extras stay optional", () => {
  const returned = photoStepsForCheck("check_in", steps);
  assert.deepEqual(
    returned.filter((step) => step.required).map((step) => step.angle),
    [QUICK_RETURN_DASH_ANGLE]
  );
  assert.equal(returned.find((step) => step.angle === "front")?.required, false);
  assert.deepEqual(
    photoStepsForCheck("check_out", steps).filter((step) => step.required).map((step) => step.angle),
    ["odometer_fuel", "front", "rear"]
  );
});

test("a gas Return needs a fuel level; an EV Return does not", () => {
  const gas = quickReturnInspectionForm({ make: "Toyota", model: "Camry", fuelGauge: "" });
  assert.equal(quickReturnFuelError(gas, "gas"), "Choose the fuel level.");
  const filled = quickReturnInspectionForm({
    make: "Toyota",
    model: "Camry",
    fuelGauge: "half",
    notes: "  low washer fluid  ",
  });
  assert.equal(quickReturnFuelError(filled, "gas"), undefined);
  assert.equal(filled.additionalComments, "low washer fluid");
  const ev = quickReturnInspectionForm({ make: "Tesla", model: "Model 3", powertrain: "ev" });
  assert.equal(quickReturnFuelError(ev, "ev"), undefined);
});
