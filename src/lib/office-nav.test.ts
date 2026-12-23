import assert from "node:assert/strict";
import test from "node:test";
import { officeCheckoutNavLinks } from "./office-nav.ts";

function labels(user: { role: string; roleTitle?: string }): string[] {
  return officeCheckoutNavLinks(user).map((link) => link.label);
}

test("office checkout nav always includes units, stuck checks, and app feedback", () => {
  assert.deepEqual(labels({ role: "management", roleTitle: "Office" }), [
    "Units",
    "Stuck checks",
    "App feedback",
  ]);
});

test("settings appears on office checkout nav only when the user has settings sections", () => {
  assert.equal(
    labels({ role: "management", roleTitle: "Office" }).includes("Settings"),
    false
  );
  assert.equal(
    labels({ role: "tech", roleTitle: "Tech" }).includes("Settings"),
    true
  );
  assert.equal(
    labels({ role: "management", roleTitle: "Manager" }).includes("Settings"),
    true
  );
  assert.equal(
    labels({ role: "super_admin", roleTitle: "Owner" }).includes("Settings"),
    true
  );
});

test("people and invites appears on office checkout nav only for access reviewers", () => {
  assert.equal(
    labels({ role: "management", roleTitle: "Office" }).includes("People and invites"),
    false
  );
  assert.equal(
    labels({ role: "tech", roleTitle: "Tech" }).includes("People and invites"),
    false
  );
  assert.equal(
    labels({ role: "management", roleTitle: "Manager" }).includes("People and invites"),
    true
  );
  assert.equal(
    labels({ role: "super_admin", roleTitle: "Owner" }).includes("People and invites"),
    true
  );
});
