import assert from "node:assert/strict";
import test from "node:test";
import {
  adminDeniedRedirect,
  adminPageAllowed,
  sessionMayOpenAdminPages,
} from "./admin-gate.ts";
import { createOfficeToken } from "./server/office-token.ts";

test("manager and owner sessions may open admin pages", () => {
  assert.equal(sessionMayOpenAdminPages("manager"), true);
  assert.equal(sessionMayOpenAdminPages("owner"), true);
  assert.equal(sessionMayOpenAdminPages("office"), false);
  assert.equal(sessionMayOpenAdminPages("driver"), false);
  assert.equal(sessionMayOpenAdminPages(null), false);
});

test("denied admin visits still go to office with the original path", () => {
  assert.equal(
    adminDeniedRedirect("/admin/vehicles/new"),
    "/office?next=%2Fadmin%2Fvehicles%2Fnew"
  );
});

test("a signed-in owner or manager opens /admin without the office PIN cookie", async () => {
  const previous = process.env.OFFICE_PIN;
  process.env.OFFICE_PIN = "pin-for-admin-gate";
  try {
    assert.equal(
      await adminPageAllowed({
        officeCookie: undefined,
        sessionCookie: "owner-session",
        lookupSessionRole: async () => "owner",
      }),
      true
    );
    assert.equal(
      await adminPageAllowed({
        officeCookie: undefined,
        sessionCookie: "manager-session",
        lookupSessionRole: async () => "manager",
      }),
      true
    );
  } finally {
    if (previous === undefined) delete process.env.OFFICE_PIN;
    else process.env.OFFICE_PIN = previous;
  }
});

test("driver, office, and signed-out visitors cannot open /admin", async () => {
  assert.equal(
    await adminPageAllowed({
      officeCookie: undefined,
      sessionCookie: "driver-session",
      lookupSessionRole: async () => "driver",
    }),
    false
  );
  assert.equal(
    await adminPageAllowed({
      officeCookie: undefined,
      sessionCookie: "office-session",
      lookupSessionRole: async () => "office",
    }),
    false
  );
  assert.equal(
    await adminPageAllowed({
      officeCookie: undefined,
      sessionCookie: undefined,
      lookupSessionRole: async () => "owner",
    }),
    false
  );
});

test("a valid office PIN cookie still opens /admin", async () => {
  const previous = process.env.OFFICE_PIN;
  process.env.OFFICE_PIN = "pin-for-admin-gate";
  try {
    const token = await createOfficeToken();
    assert.ok(token);
    assert.equal(
      await adminPageAllowed({
        officeCookie: token,
        sessionCookie: undefined,
        lookupSessionRole: async () => null,
      }),
      true
    );
  } finally {
    if (previous === undefined) delete process.env.OFFICE_PIN;
    else process.env.OFFICE_PIN = previous;
  }
});

test("a session lookup failure keeps /admin closed", async () => {
  assert.equal(
    await adminPageAllowed({
      officeCookie: undefined,
      sessionCookie: "broken-session",
      lookupSessionRole: async () => {
        throw new Error("database unavailable");
      },
    }),
    false
  );
});
