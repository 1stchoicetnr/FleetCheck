import assert from "node:assert/strict";
import test from "node:test";
import { deliverOutboxItem, type CheckoutOutboxItem } from "./checkout-idempotency.ts";
import { readCheckoutCreateFields } from "./checkout-missing.ts";
import { outboxLines } from "./outbox-summary.ts";
import {
  ODOMETER_FIX_COPY,
  ODOMETER_SERVER_MESSAGE,
  OdometerInputError,
  driverSafeCreateError,
  isOdometerFixableMessage,
  odometerForStorage,
  odometerStartError,
  parseOdometerInput,
  serverOdometerError,
} from "./odometer-input.ts";

const createBody = {
  companyId: "company-rad-cab",
  vehicleId: "vehicle-2",
  unitNumber: "02",
  make: "Chrysler",
  model: "200",
  driverName: "Nathan Hutchinson",
  dispatcherName: "Office",
  year: 2016,
};

function queued(odometer: number, lastError?: string): CheckoutOutboxItem {
  return {
    id: "chk-unit-02-nathan",
    draftId: "draft-unit-02",
    attempts: 10,
    nextAttemptAt: new Date(0).toISOString(),
    createdAt: "2026-11-30T11:17:00.000Z",
    uploadedTokens: {},
    companyId: "company-rad-cab",
    vehicleId: "vehicle-2",
    unitNumber: "02",
    year: 2016,
    make: "Chrysler",
    model: "200",
    odometer,
    driverName: "Nathan Hutchinson",
    dispatcherName: "Office",
    type: "check_out",
    photos: [],
    lastError,
    lastStatus: lastError ? 500 : undefined,
  };
}

test("odometer 0.36513 is blocked and suggests the digits with the dot removed", () => {
  for (const value of ["0.36513", 0.36513]) {
    const parsed = parseOdometerInput(value);
    assert.equal(parsed.ok, false);
    if (!parsed.ok) {
      assert.equal(parsed.reason, "decimal");
      assert.equal(parsed.message, "Odometer must be a whole number. Did you mean 36,513?");
    }
    assert.equal(serverOdometerError(value), ODOMETER_SERVER_MESSAGE);
    assert.equal(readCheckoutCreateFields({ ...createBody, odometer: value }), null);
  }
  assert.equal(
    odometerStartError("0.36513", false),
    "Odometer must be a whole number. Did you mean 36,513?"
  );
  assert.throws(() => odometerForStorage(0.36513), OdometerInputError);
});

test("whole numbers and thousands commas are accepted", () => {
  assert.deepEqual(parseOdometerInput("365130"), { ok: true, miles: 365130 });
  assert.deepEqual(parseOdometerInput(365130), { ok: true, miles: 365130 });
  assert.deepEqual(parseOdometerInput("365,130"), { ok: true, miles: 365130 });
  assert.deepEqual(parseOdometerInput("036513"), { ok: true, miles: 36513 });
  assert.equal(odometerStartError("365,130", true), undefined);
  assert.equal(serverOdometerError("365,130"), null);
  assert.equal(serverOdometerError(365130), null);
  assert.equal(odometerForStorage("365,130"), 365130);
  assert.equal(readCheckoutCreateFields({ ...createBody, odometer: "365,130" })?.odometer, 365130);
  assert.equal(readCheckoutCreateFields({ ...createBody, odometer: 365130 })?.odometer, 365130);
});

test("negative, empty, and absurd odometers are rejected", () => {
  const negative = parseOdometerInput("-5");
  assert.equal(negative.ok, false);
  if (!negative.ok) assert.equal(negative.reason, "negative");
  assert.equal(parseOdometerInput(-5).ok, false);
  assert.equal(serverOdometerError(-5), ODOMETER_SERVER_MESSAGE);
  assert.equal(serverOdometerError("-5"), ODOMETER_SERVER_MESSAGE);
  assert.equal(readCheckoutCreateFields({ ...createBody, odometer: -5 }), null);

  const empty = parseOdometerInput("  ");
  assert.equal(empty.ok, false);
  if (!empty.ok) {
    assert.equal(empty.reason, "empty");
    assert.equal(empty.message, "Enter the odometer reading.");
  }
  assert.equal(odometerStartError("", false), undefined);
  assert.equal(odometerStartError("", true), "Enter the odometer reading.");
  assert.equal(serverOdometerError(""), null);
  assert.equal(serverOdometerError(null), null);

  for (const value of [2_000_001, "2000001", "9,999,999"]) {
    const parsed = parseOdometerInput(value);
    assert.equal(parsed.ok, false);
    if (!parsed.ok) assert.equal(parsed.reason, "high");
    assert.equal(serverOdometerError(value), ODOMETER_SERVER_MESSAGE);
  }
  assert.deepEqual(parseOdometerInput(2_000_000), { ok: true, miles: 2_000_000 });
  assert.deepEqual(parseOdometerInput(0), { ok: true, miles: 0 });
});

test("a fixable odometer 400 does not retry and the Fix button opens the mileage", async () => {
  let creates = 0;
  const transport = {
    async create() {
      creates += 1;
      return { id: "should-not-create" } as never;
    },
    async upload() {
      throw new Error("should not upload");
    },
  };
  const save = async () => undefined;
  const first = await deliverOutboxItem(queued(0.36513, "Failed to create report"), transport, save, 1_000);
  assert.equal(creates, 0);
  assert.equal(first.done, false);
  assert.equal(first.item.permanent, true);
  assert.equal(first.item.lastStatus, 400);
  assert.equal(first.item.lastError, ODOMETER_SERVER_MESSAGE);
  assert.equal(isOdometerFixableMessage(first.item.lastError), true);

  const again = await deliverOutboxItem(first.item, transport, save, 1_000 + 15_000);
  assert.equal(creates, 0);
  assert.equal(again.item, first.item);

  const released = { ...first.item, permanent: false, nextAttemptAt: new Date(1_000).toISOString() };
  const retried = await deliverOutboxItem(released, transport, save, 1_000 + 15_000);
  assert.equal(creates, 0);
  assert.equal(retried.item.permanent, true);

  const lines = outboxLines([first.item], { signedIn: true, role: "driver" });
  assert.equal(lines[0]?.fixHref, "/checkout/draft-unit-02?focus=odometer");
  assert.equal(lines[0]?.problem, ODOMETER_FIX_COPY);

  const stillOnPhone = queued(0.36513, "Failed to create report");
  const stuck = outboxLines([stillOnPhone], { signedIn: true, role: "driver" });
  assert.equal(stuck[0]?.fixHref, "/checkout/draft-unit-02?focus=odometer");
  assert.match(stuck[0]?.problem ?? "", /Not sent\. Here's what's missing/);
  assert.doesNotMatch(stuck[0]?.problem ?? "", /keep trying/);
});

test("a mileage mismatch 400 does not retry and Fix opens the odometer", async () => {
  const message = "That mileage looks like Unit #5. Switch to Unit #5, or fix the reading.";
  let creates = 0;
  const transport = {
    async create() {
      creates += 1;
      throw Object.assign(new Error(message), { status: 400 });
    },
    async upload() {
      throw new Error("should not upload");
    },
  };
  const save = async () => undefined;
  const first = await deliverOutboxItem(queued(237_658), transport, save, 1_000);
  assert.equal(creates, 1);
  assert.equal(first.done, false);
  assert.equal(first.item.permanent, true);
  assert.equal(first.item.lastStatus, 400);
  assert.equal(first.item.lastError, message);
  assert.equal(isOdometerFixableMessage(message), true);

  const again = await deliverOutboxItem(first.item, transport, save, 1_000 + 15_000);
  assert.equal(creates, 1);
  assert.equal(again.item, first.item);

  const lines = outboxLines([first.item], { signedIn: true, role: "driver" });
  assert.equal(lines[0]?.fixHref, "/checkout/draft-unit-02?focus=odometer");
  assert.equal(lines[0]?.problem, message);
  assert.doesNotMatch(lines[0]?.problem ?? "", /keep trying/);
});

test("a database integer syntax error on create is a fixable 400, not a bare 500", () => {
  const dbError = Object.assign(new Error('invalid input syntax for type integer: "0.36513"'), {
    code: "22P02",
  });
  assert.deepEqual(driverSafeCreateError(dbError, "Failed to create report"), {
    status: 400,
    error: ODOMETER_SERVER_MESSAGE,
  });
  assert.equal(driverSafeCreateError(dbError, "Failed to save photo"), null);
  assert.deepEqual(driverSafeCreateError(new OdometerInputError(), "Failed to create report"), {
    status: 400,
    error: ODOMETER_SERVER_MESSAGE,
  });
});
