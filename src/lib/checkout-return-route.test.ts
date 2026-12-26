import assert from "node:assert/strict";
import test from "node:test";
import { missingCheckoutFieldLabels, readCheckoutCreateFields } from "./checkout-missing.ts";
import { dispatcherRequiredFor, quickReturnFuelError, signatureRequiredFor } from "./quick-return.ts";
import { inferPowertrain } from "./inspection-form.ts";

/** Same create-route checks POST /api/checkout-reports uses before storing a report. */
function createRouteRefusal(body: {
  companyId?: string;
  vehicleId?: string;
  unitNumber?: string;
  make?: string;
  model?: string;
  driverName?: string;
  dispatcherName?: string;
  year?: number;
  odometer?: number;
  type?: "check_in" | "check_out";
  signatureDataUrl?: string;
  fuelGauge?: "" | "half";
  powertrain?: "gas" | "ev";
}): string | null {
  const type = body.type === "check_in" ? "check_in" : "check_out";
  const fields = readCheckoutCreateFields({ ...body, type });
  if (!fields) {
    const missing = missingCheckoutFieldLabels({ ...body, type });
    return `Missing required checkout fields: ${missing.join(", ")}`;
  }
  if (signatureRequiredFor(type) && !body.signatureDataUrl?.trim()) {
    return "Driver signature is required";
  }
  if (type === "check_in") {
    const powertrain = inferPowertrain(body.make, body.model, body.powertrain);
    return quickReturnFuelError({ fuelGauge: body.fuelGauge, powertrain } as never, powertrain) ?? null;
  }
  if (dispatcherRequiredFor(type) && !fields.dispatcherName) {
    return "Missing required checkout fields: dispatcher";
  }
  return null;
}

const complete = {
  companyId: "company-rad-cab",
  vehicleId: "vehicle-12",
  unitNumber: "12",
  make: "Toyota",
  model: "Camry",
  driverName: "Ada Lovelace",
  year: 2022,
  odometer: 145900,
};

test("POST create accepts a Return with no dispatcher and no signature", () => {
  assert.equal(
    createRouteRefusal({
      ...complete,
      type: "check_in",
      dispatcherName: "",
      fuelGauge: "half",
    }),
    null
  );
});

test("POST create still refuses a Check out with no dispatcher or signature", () => {
  assert.match(
    createRouteRefusal({
      ...complete,
      type: "check_out",
      dispatcherName: "",
      signatureDataUrl: "data:image/png;base64,sig",
      fuelGauge: "half",
    }) ?? "",
    /dispatcher/
  );
  assert.equal(
    createRouteRefusal({
      ...complete,
      type: "check_out",
      dispatcherName: "Pat",
      fuelGauge: "half",
    }),
    "Driver signature is required"
  );
});

test("POST create refuses a gas Return with no fuel level", () => {
  assert.equal(
    createRouteRefusal({
      ...complete,
      type: "check_in",
      dispatcherName: "",
      fuelGauge: "",
    }),
    "Choose the fuel level."
  );
});
