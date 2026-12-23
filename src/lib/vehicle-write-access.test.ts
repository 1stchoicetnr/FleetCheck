import assert from "node:assert/strict";
import test from "node:test";
import {
  canCreateVehicleAsEditor,
  newVehicleCreateDenial,
} from "./vehicle-write-access.ts";

test("owner and manager sessions can create vehicles without the office PIN", () => {
  assert.equal(
    canCreateVehicleAsEditor({ role: "owner", userId: "u1", officePin: false }),
    true
  );
  assert.equal(
    canCreateVehicleAsEditor({ role: "manager", userId: "u2", officePin: false }),
    true
  );
  assert.equal(newVehicleCreateDenial({ role: "owner", userId: "u1", officePin: false }, false), null);
  assert.equal(newVehicleCreateDenial({ role: "manager", userId: "u2", officePin: false }, false), null);
});

test("office, driver, and signed-out visitors cannot create vehicles from admin", () => {
  assert.deepEqual(
    newVehicleCreateDenial({ role: "office", userId: "u3", officePin: false }, true),
    { status: 403, error: "Manager access is required." }
  );
  assert.deepEqual(
    newVehicleCreateDenial({ role: "driver", userId: "u4", officePin: false }, false),
    { status: 403, error: "Only a manager can add units right now." }
  );
  assert.deepEqual(
    newVehicleCreateDenial({ role: null, userId: null, officePin: false }, true),
    { status: 401, error: "Sign in required." }
  );
});

test("a driver may still add a unit when the office toggle is on", () => {
  assert.equal(
    newVehicleCreateDenial({ role: "driver", userId: "u4", officePin: false }, true),
    null
  );
});

test("the legacy office PIN can still create a vehicle while it is open", () => {
  assert.equal(
    canCreateVehicleAsEditor({ role: null, userId: null, officePin: true }),
    true
  );
  assert.equal(
    newVehicleCreateDenial({ role: null, userId: null, officePin: true }, false),
    null
  );
});
