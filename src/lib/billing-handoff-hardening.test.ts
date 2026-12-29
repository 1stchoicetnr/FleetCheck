import assert from "node:assert/strict";
import test from "node:test";
import {
  HANDOFF_ERROR_MESSAGE,
  billingHandoffErrorPath,
  handoffErrorReturnHref,
  shouldShowHandoffError,
} from "./billing-handoff-error.ts";
import {
  chooseHandoffOrSession,
  requestPrefersHandoffCookie,
} from "./billing-handoff-auth.ts";
import {
  billingHandoffSubmitRedirect,
  recoveredHandoffReturnUrl,
  recoverBillingHandoffState,
} from "./billing-handoff-nav.ts";
import {
  HANDOFF_TTL_SEC,
  clearHandoffCookieOptions,
  exchangeHandoffToken,
  signHandoffPayload,
  type BillingHandoffPayload,
} from "./billing-handoff-token.ts";
import { advanceSwitchFlow } from "./billing-switch.ts";

const KEY = "test-sync-key-do-not-use";
const NOW = Date.parse("2026-12-27T12:00:00.000Z");
const BILLING_RETURN = "https://rad-cab-billing.vercel.app/driver";

function payload(overrides: Partial<BillingHandoffPayload> = {}): BillingHandoffPayload {
  return {
    driverId: "drv-1",
    driverName: "Ken Taylor",
    driverType: "hourly",
    action: "checkout",
    unit: "02",
    returnUrl: BILLING_RETURN,
    exp: Math.floor(NOW / 1000) + HANDOFF_TTL_SEC,
    ...overrides,
  };
}

function headers(referer?: string) {
  return {
    get(name: string) {
      if (name === "referer" || name === "referrer") return referer ?? null;
      return null;
    },
  };
}

test("invalid or expired handoff tokens redirect with handoffError instead of a silent login wall", () => {
  const expired = exchangeHandoffToken(
    signHandoffPayload(payload({ exp: Math.floor(NOW / 1000) - 1 }), KEY),
    KEY,
    undefined,
    NOW
  );
  assert.equal(expired.ok, false);
  if (!expired.ok) {
    assert.equal(expired.reason, "expired");
    assert.equal(expired.dest, "/checkout?handoffError=expired");
    assert.equal(expired.clearCookie, true);
    assert.equal(expired.setCookie, false);
  }

  const missing = exchangeHandoffToken(null, KEY, BILLING_RETURN, NOW);
  assert.equal(missing.ok, false);
  if (!missing.ok) {
    assert.match(missing.dest, /handoffError=missing/);
    assert.match(missing.dest, /returnUrl=/);
  }

  const badSig = exchangeHandoffToken(signHandoffPayload(payload(), KEY), "other-key", undefined, NOW);
  assert.equal(badSig.ok, false);
  if (!badSig.ok) assert.equal(badSig.dest, "/checkout?handoffError=bad_signature");

  const evilReturn = exchangeHandoffToken(
    signHandoffPayload(payload({ returnUrl: "https://evil.example/steal" }), KEY),
    KEY,
    "https://evil.example/steal",
    NOW
  );
  assert.equal(evilReturn.ok, false);
  if (!evilReturn.ok) {
    assert.equal(evilReturn.reason, "invalid_return_url");
    assert.equal(evilReturn.dest.includes("evil.example"), false);
  }
});

test("handoffError shows the Driver Portal notice instead of a Sign in first wall", () => {
  assert.equal(
    HANDOFF_ERROR_MESSAGE,
    "This Driver Portal link expired or is invalid. Go back to the Driver Portal and try again."
  );
  assert.equal(shouldShowHandoffError(new URLSearchParams("handoffError=expired")), true);
  assert.equal(shouldShowHandoffError(new URLSearchParams("")), false);
  assert.equal(shouldShowHandoffError(new URLSearchParams("handoffError=not-a-reason")), false);
  assert.equal(handoffErrorReturnHref(undefined), "https://rad-cab-billing.vercel.app/");
  assert.equal(handoffErrorReturnHref(BILLING_RETURN), BILLING_RETURN);
  assert.equal(handoffErrorReturnHref("https://evil.example/"), "https://rad-cab-billing.vercel.app/");
  assert.equal(
    billingHandoffErrorPath("malformed", "https://evil.example/"),
    "/checkout?handoffError=malformed"
  );
});

test("checkout recovers a validated returnUrl from cookie state when sessionStorage is empty", () => {
  const recovered = recoverBillingHandoffState(
    {},
    {
      driverId: "drv-1",
      driverName: "Ken Taylor",
      action: "checkout",
      returnUrl: BILLING_RETURN,
    }
  );
  assert.equal(recovered.returnUrl, BILLING_RETURN);
  assert.equal(recoveredHandoffReturnUrl({}, { returnUrl: BILLING_RETURN }), BILLING_RETURN);
  assert.equal(
    recoveredHandoffReturnUrl({}, { returnUrl: "https://evil.example/phish" }),
    null
  );
  assert.equal(
    recoveredHandoffReturnUrl({ returnUrl: BILLING_RETURN }, { returnUrl: "https://evil.example/" }),
    BILLING_RETURN
  );
});

test("a finished handoff submit redirects immediately to a validated Billing returnUrl", () => {
  assert.equal(billingHandoffSubmitRedirect(BILLING_RETURN, true), BILLING_RETURN);
  assert.equal(billingHandoffSubmitRedirect("https://evil.example/steal", true), null);
  assert.equal(billingHandoffSubmitRedirect("http://rad-cab-billing.vercel.app/driver", true), null);
  assert.equal(billingHandoffSubmitRedirect(BILLING_RETURN, false), null);
  const step1 = advanceSwitchFlow({ action: "switch", switchStep: 1 }, "check_in");
  assert.equal(step1.redirectToReturnUrl, false);
  assert.equal(billingHandoffSubmitRedirect(BILLING_RETURN, step1.redirectToReturnUrl), null);
  const step2 = advanceSwitchFlow({ action: "switch", switchStep: 2 }, "check_out");
  assert.equal(billingHandoffSubmitRedirect(BILLING_RETURN, step2.redirectToReturnUrl), BILLING_RETURN);
});

test("handoff cookie wins on checkout and stays off office pages", () => {
  assert.equal(
    requestPrefersHandoffCookie({
      url: "https://fleet-check-eight.vercel.app/api/auth/session",
      headers: headers("https://fleet-check-eight.vercel.app/checkout"),
    }),
    true
  );
  assert.equal(
    requestPrefersHandoffCookie({
      url: "https://fleet-check-eight.vercel.app/api/checkout-reports",
      headers: headers("https://fleet-check-eight.vercel.app/checkout/draft-1"),
    }),
    true
  );
  assert.equal(
    requestPrefersHandoffCookie({
      url: "https://fleet-check-eight.vercel.app/api/auth/session",
      headers: headers("https://fleet-check-eight.vercel.app/office"),
    }),
    false
  );
  assert.equal(
    requestPrefersHandoffCookie({
      url: "https://fleet-check-eight.vercel.app/admin",
      headers: headers(),
    }),
    false
  );

  const handoff = { source: "handoff", userId: "billing:drv-1" };
  const session = { source: "session", userId: "user-office" };
  const open = { source: "open", userId: null };
  assert.deepEqual(chooseHandoffOrSession(true, handoff, session, open), handoff);
  assert.deepEqual(chooseHandoffOrSession(false, handoff, session, open), session);
  assert.deepEqual(chooseHandoffOrSession(false, handoff, null, open), handoff);
  const driverSession = { source: "session", userId: "user-driver", role: "driver" };
  assert.deepEqual(
    chooseHandoffOrSession(driverSession.role === "driver", handoff, driverSession, open),
    handoff
  );
});

test("logout and handoff completion expire the fc_billing_handoff cookie", () => {
  const cleared = clearHandoffCookieOptions();
  assert.equal(cleared.maxAge, 0);
  assert.equal(cleared.httpOnly, true);
  assert.equal(cleared.path, "/");
});

test("a valid token still lands on Checkout with the Billing query fields", () => {
  const ok = exchangeHandoffToken(signHandoffPayload(payload(), KEY), KEY, undefined, NOW);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.match(ok.dest, /^\/checkout\?/);
    assert.match(ok.dest, /driver=Ken(\+|%20)Taylor/);
    assert.equal(ok.setCookie, true);
  }
});
