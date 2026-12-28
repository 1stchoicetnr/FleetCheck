import assert from "node:assert/strict";
import test from "node:test";
import {
  advanceSwitchFlow,
  shouldPrefillHandoffUnit,
  startSwitchFlow,
  switchBannerText,
} from "./billing-switch.ts";
import { checkoutTypeForBillingAction, parseBillingHandoffQuery } from "./billing-query.ts";

test("switch starts as Return on the old unit", () => {
  const start = startSwitchFlow("2");
  assert.equal(start.switchStep, 1);
  assert.equal(start.checkoutType, "check_in");
  assert.equal(start.unit, "2");
  assert.equal(switchBannerText(1), "Step 1 of 2: Return old unit");
  assert.equal(checkoutTypeForBillingAction("switch", 1), "check_in");
  assert.equal(shouldPrefillHandoffUnit("switch", 1), true);
});

test("after Return, switch moves to Check out and does not redirect yet", () => {
  const next = advanceSwitchFlow({ action: "switch", switchStep: 1 }, "check_in");
  assert.equal(next.done, false);
  assert.equal(next.redirectToReturnUrl, false);
  assert.equal(next.next?.switchStep, 2);
  assert.equal(next.next?.checkoutType, "check_out");
  assert.equal(switchBannerText(2), "Step 2 of 2: Check out new unit");
  assert.equal(shouldPrefillHandoffUnit("switch", 2), false);
});

test("after the second Check out, switch is done and may redirect", () => {
  const done = advanceSwitchFlow({ action: "switch", switchStep: 2 }, "check_out");
  assert.equal(done.done, true);
  assert.equal(done.redirectToReturnUrl, true);
});

test("checkout and checkin handoff actions redirect after one submit", () => {
  assert.equal(advanceSwitchFlow({ action: "checkout" }, "check_out").redirectToReturnUrl, true);
  assert.equal(advanceSwitchFlow({ action: "checkin" }, "check_in").redirectToReturnUrl, true);
  assert.equal(checkoutTypeForBillingAction("checkout"), "check_out");
  assert.equal(checkoutTypeForBillingAction("checkin"), "check_in");
});

test("query params parse driver, unit, action, and a safe returnUrl", () => {
  const state = parseBillingHandoffQuery(
    new URLSearchParams(
      "driver=Ken+Taylor&driverId=drv-1&driverType=hourly&action=switch&unit=02&returnUrl=https://rad-cab-billing.vercel.app/driver"
    )
  );
  assert.equal(state.driverName, "Ken Taylor");
  assert.equal(state.driverId, "drv-1");
  assert.equal(state.driverType, "hourly");
  assert.equal(state.action, "switch");
  assert.equal(state.unit, "02");
  assert.equal(state.switchStep, 1);
  assert.equal(state.returnUrl, "https://rad-cab-billing.vercel.app/driver");
});

test("query returnUrl from another origin is dropped", () => {
  const state = parseBillingHandoffQuery(
    new URLSearchParams("driver=Ken&action=checkout&returnUrl=https://evil.example/")
  );
  assert.equal(state.returnUrl, undefined);
});
