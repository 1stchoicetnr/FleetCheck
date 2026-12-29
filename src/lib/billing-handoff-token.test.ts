import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import {
  HANDOFF_TTL_SEC,
  signHandoffPayload,
  verifyHandoffToken,
  type BillingHandoffPayload,
} from "./billing-handoff-token.ts";
import { validateBillingReturnUrl } from "./billing-return-url.ts";

const KEY = "test-sync-key-do-not-use";
const NOW = Date.parse("2026-12-27T12:00:00.000Z");

function payload(overrides: Partial<BillingHandoffPayload> = {}): BillingHandoffPayload {
  return {
    driverId: "drv-1",
    driverName: "Ken Taylor",
    driverType: "hourly",
    action: "checkout",
    unit: "02",
    returnUrl: "https://rad-cab-billing.vercel.app/driver",
    exp: Math.floor(NOW / 1000) + HANDOFF_TTL_SEC,
    ...overrides,
  };
}

test("a valid HMAC-SHA256 handoff token verifies", () => {
  const token = signHandoffPayload(payload(), KEY);
  const result = verifyHandoffToken(token, KEY, NOW);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.payload.driverName, "Ken Taylor");
    assert.equal(result.payload.driverType, "hourly");
    assert.equal(result.payload.action, "checkout");
  }
});

test("an expired Unix-seconds token is rejected", () => {
  const token = signHandoffPayload(payload({ exp: Math.floor(NOW / 1000) - 1 }), KEY);
  const result = verifyHandoffToken(token, KEY, NOW);
  assert.deepEqual(result, { ok: false, reason: "expired" });
});

test("a 30-minute Unix-seconds TTL is accepted and a longer TTL is rejected", () => {
  const ok = verifyHandoffToken(
    signHandoffPayload(payload({ exp: Math.floor(NOW / 1000) + 30 * 60 }), KEY),
    KEY,
    NOW
  );
  assert.equal(ok.ok, true);
  const tooLong = verifyHandoffToken(
    signHandoffPayload(payload({ exp: Math.floor(NOW / 1000) + 2 * 60 * 60 }), KEY),
    KEY,
    NOW
  );
  assert.equal(tooLong.ok, false);
});

test("millisecond exp values are accepted when greater than 1e12", () => {
  const token = signHandoffPayload(payload({ exp: NOW + 10 * 60 * 1000 }), KEY);
  const result = verifyHandoffToken(token, KEY, NOW);
  assert.equal(result.ok, true);
});

test("a tampered payload fails signature verification", () => {
  const token = signHandoffPayload(payload(), KEY);
  const [body, sig] = token.split(".");
  const tamperedBody = Buffer.from(
    JSON.stringify({ ...payload(), driverName: "Someone Else" }),
    "utf8"
  ).toString("base64url");
  const result = verifyHandoffToken(`${tamperedBody}.${sig}`, KEY, NOW);
  assert.deepEqual(result, { ok: false, reason: "bad_signature" });
  assert.notEqual(tamperedBody, body);
});

test("the wrong HMAC key is rejected", () => {
  const token = signHandoffPayload(payload(), KEY);
  const result = verifyHandoffToken(token, "other-key", NOW);
  assert.deepEqual(result, { ok: false, reason: "bad_signature" });
});

test("an unset SYNC_API_KEY cannot verify a token", () => {
  const token = signHandoffPayload(payload(), KEY);
  assert.deepEqual(verifyHandoffToken(token, "", NOW), { ok: false, reason: "missing_key" });
  assert.deepEqual(verifyHandoffToken(token, undefined, NOW), { ok: false, reason: "missing_key" });
});

test("a missing token is rejected separately from a malformed token", () => {
  assert.deepEqual(verifyHandoffToken("", KEY, NOW), { ok: false, reason: "missing" });
  assert.deepEqual(verifyHandoffToken(null, KEY, NOW), { ok: false, reason: "missing" });
  assert.deepEqual(verifyHandoffToken("not-a-token", KEY, NOW), { ok: false, reason: "malformed" });
});

test("returnUrl must stay on https://rad-cab-billing.vercel.app", () => {
  assert.equal(
    validateBillingReturnUrl("https://rad-cab-billing.vercel.app/driver/home"),
    "https://rad-cab-billing.vercel.app/driver/home"
  );
  assert.equal(validateBillingReturnUrl("https://evil.example/phish"), null);
  assert.equal(validateBillingReturnUrl("http://rad-cab-billing.vercel.app/driver"), null);
  assert.equal(validateBillingReturnUrl("https://rad-cab-billing.vercel.app.evil.com/"), null);
  const token = signHandoffPayload(
    payload({ returnUrl: "https://evil.example/steal" }),
    KEY
  );
  assert.deepEqual(verifyHandoffToken(token, KEY, NOW), {
    ok: false,
    reason: "invalid_return_url",
  });
});

test("HMAC uses SHA-256 over the payload segment", () => {
  const body = Buffer.from(JSON.stringify(payload()), "utf8").toString("base64url");
  const sig = createHmac("sha256", KEY).update(body).digest("base64url");
  const result = verifyHandoffToken(`${body}.${sig}`, KEY, NOW);
  assert.equal(result.ok, true);
});
