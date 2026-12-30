import assert from "node:assert/strict";
import test from "node:test";
import {
  driverMayCorrectUnsentCheck,
  driverMayDiscardUnsentCheck,
  driverMayReadOwnCheck,
} from "./checkout-driver-access.ts";
import {
  checkoutDraftFromOutbox,
  checkoutDraftFromReport,
  inspectionAnswersChanged,
  serverFixDraftId,
} from "./checkout-driver-fix.ts";
import {
  applyCheckoutHeaderFix,
  headerFixFieldsForQueuedCheck,
} from "./checkout-header-fix.ts";
import {
  deliverOutboxItem,
  idempotencyKeyForCheck,
  mergeOutboxAttempt,
  type CheckoutOutboxItem,
} from "./checkout-idempotency.ts";
import { checkoutFixHref, missingCheckoutFieldsError } from "./checkout-missing.ts";
import { chooseCheckoutDraft } from "./checkout-draft-day.ts";
import {
  loadServerReportsForOutbox,
  reconcileOutboxWithServer,
  removeSentOutboxItems,
} from "./checkout-reconcile.ts";
import { sentBlockedByMissingPhotos } from "./checkout-completion.ts";
import { DRIVER_UPLOAD_WINDOW_MS, driverPhotoWindowClosed } from "./photo-window.ts";
import { buildMyCheckRows } from "./my-check-rows.ts";
import {
  annotateUnsentReport,
  localUnsentReason,
  serverUnsentReason,
  stillFailingNote,
  UNSENT_NEW_CHECK_NOTE,
} from "./my-check-failure.ts";
import { createEmptyInspectionForm } from "./inspection-form.ts";
import { PHOTO_ANGLES, walkaroundPhotoSteps } from "./types.ts";
import type { CheckoutReport } from "./types.ts";

const NOW = new Date("2026-12-20T16:00:00.000Z");
const SIGNED = "2026-12-19T18:00:00.000Z";
const DRAFT_ID = "cr-company-vehicle-8-check_out-bonnie-2026-12-19";
const SIGNATURE = "data:image/png;base64,sig";
const STEPS = walkaroundPhotoSteps(PHOTO_ANGLES);

function failedItem(overrides: Partial<CheckoutOutboxItem> = {}): CheckoutOutboxItem {
  const signedAt = overrides.signedAt ?? SIGNED;
  const draftId = overrides.draftId ?? DRAFT_ID;
  return {
    id: idempotencyKeyForCheck(draftId, signedAt),
    draftId,
    attempts: 1,
    nextAttemptAt: new Date(0).toISOString(),
    createdAt: signedAt,
    uploadedTokens: {},
    companyId: "company-rad-cab",
    vehicleId: "vehicle-8",
    unitNumber: "8",
    year: 2018,
    make: "Ford",
    model: "Transit",
    odometer: 120000,
    driverName: "Bonnie Alley",
    driverUserId: "user-bonnie",
    dispatcherName: "",
    type: "check_out",
    signatureDataUrl: SIGNATURE,
    signedAt,
    photos: [{ angle: "front", dataUrl: "data:image/jpeg;base64,front", capturedAt: signedAt }],
    lastError: missingCheckoutFieldsError(["dispatcher"]),
    lastStatus: 400,
    permanent: true,
    ...overrides,
  };
}

function report(overrides: Partial<CheckoutReport> = {}): CheckoutReport {
  return {
    id: "report-bonnie",
    companyId: "company-rad-cab",
    vehicleId: "vehicle-8",
    unitNumber: "8",
    year: 2018,
    make: "Ford",
    model: "Transit",
    odometer: 120000,
    driverName: "Bonnie Alley",
    driverUserId: "user-bonnie",
    dispatcherName: "Bell",
    type: "check_out",
    photos: [],
    status: "uploading",
    completedAt: SIGNED,
    reviewStatus: "pending",
    flagged: false,
    synced: true,
    createdAt: SIGNED,
    signatureDataUrl: SIGNATURE,
    signedAt: SIGNED,
    idempotencyKey: idempotencyKeyForCheck(DRAFT_ID, SIGNED),
    ...overrides,
  };
}

test("my checks shows the stored failure reason instead of a generic retry note", () => {
  const item = failedItem({
    lastError: missingCheckoutFieldsError(["odometer"]),
    odometer: 12.5,
  });
  const rows = buildMyCheckRows({ outbox: [item], local: [], remote: [], now: NOW });
  assert.match(rows[0]?.failureReason ?? "", /odometer|whole-number|mileage/i);
  assert.equal(rows[0]?.canFix, true);
  assert.equal(rows[0]?.fixHref, `/checkout/${DRAFT_ID}?focus=odometer`);
  assert.equal(stillFailingNote(rows[0]?.failureReason), rows[0]?.failureReason);
  assert.notEqual(stillFailingNote(rows[0]?.failureReason), "Trying again. Stay on this page until it says Sent.");
});

test("server-only unsent rows name the missing photos", () => {
  const unsent = annotateUnsentReport(report({ photos: [] }), STEPS, NOW.getTime());
  assert.ok((unsent.missingPhotoNames ?? []).length > 0);
  assert.match(unsent.unsentReason ?? "", /Missing photos?:/);
  const rows = buildMyCheckRows({
    outbox: [],
    local: [],
    remote: [unsent],
    now: new Date("2026-12-19T20:00:00.000Z"),
  });
  assert.equal(rows[0]?.unfinished, true);
  assert.match(rows[0]?.failureReason ?? "", /Missing photos?:/);
  assert.equal(rows[0]?.canFix, true);
  assert.equal(rows[0]?.draftId, serverFixDraftId("report-bonnie"));
});

test("fixing odometer, signature, inspection answers, and photos keeps the same report key", async () => {
  const odometerItem = failedItem({
    lastError: "Odometer must be a whole number, like 365130.",
    odometer: 12.5 as unknown as number,
    dispatcherName: "Bell",
  });
  assert.deepEqual(headerFixFieldsForQueuedCheck(odometerItem), ["odometer"]);
  const odometerFixed = applyCheckoutHeaderFix({
    item: odometerItem,
    values: { odometer: "120500" },
    nowIso: NOW.toISOString(),
  });
  assert.equal(odometerFixed.item?.id, odometerItem.id);
  assert.equal(odometerFixed.item?.odometer, 120500);

  const signatureItem = failedItem({
    lastError: "Driver signature is required",
    signatureDataUrl: undefined,
    dispatcherName: "Bell",
  });
  assert.equal(checkoutFixHref(DRAFT_ID, signatureItem.lastError), `/checkout/${DRAFT_ID}?fix=signature`);
  const rebuilt = checkoutDraftFromOutbox(signatureItem, "user-bonnie");
  assert.equal(rebuilt.id, DRAFT_ID);
  assert.equal(rebuilt.idempotencyKey, signatureItem.id);
  rebuilt.signatureDataUrl = SIGNATURE;
  assert.equal(rebuilt.signedAt, SIGNED);

  const before = createEmptyInspectionForm("gas");
  const after = { ...before, interiorClean: "yes" as const };
  assert.equal(inspectionAnswersChanged(before, after), true);
  assert.equal(inspectionAnswersChanged(before, before), false);

  const photoItem = failedItem({
    lastError: "This check still needs its photos before it can be sent.",
    dispatcherName: "Bell",
    serverReportId: "report-bonnie",
  });
  assert.equal(checkoutFixHref(DRAFT_ID, photoItem.lastError), `/checkout/${DRAFT_ID}?fix=photos`);

  const creates: string[] = [];
  let stored = mergeOutboxAttempt(odometerItem, {
    ...odometerFixed.item!,
    photos: odometerItem.photos,
  });
  const sent = await deliverOutboxItem(
    stored,
    {
      async create(queued) {
        creates.push(queued.id);
        return { id: "report-same" } as never;
      },
      async upload() {
        return { id: "report-same" } as never;
      },
      async markSent() {
        return { id: "report-same", sentAt: NOW.toISOString() } as never;
      },
    },
    async (next) => {
      stored = next;
    },
    NOW.getTime()
  );
  assert.equal(sent.done, true);
  stored = { ...stored, serverReportId: "report-same" };
  const again = await deliverOutboxItem(
    stored,
    {
      async create(queued) {
        creates.push(queued.id);
        return { id: "report-same" } as never;
      },
      async upload() {
        return { id: "report-same" } as never;
      },
      async markSent() {
        return { id: "report-same", sentAt: NOW.toISOString() } as never;
      },
    },
    async (next) => {
      stored = next;
    },
    NOW.getTime()
  );
  assert.equal(again.done, true);
  assert.deepEqual(creates, [odometerItem.id]);
});

test("driver correction and discard refuse sent checks and other drivers", () => {
  const own = { driverUserId: "user-bonnie", driverName: "Bonnie Alley" };
  const actor = { userId: "user-bonnie", name: "Bonnie Alley" };
  const other = { userId: "user-sam", name: "Sam" };
  assert.equal(driverMayCorrectUnsentCheck(own, actor).ok, true);
  assert.equal(driverMayDiscardUnsentCheck(own, actor).ok, true);
  assert.equal(driverMayReadOwnCheck({ ...own, archivedAt: NOW.toISOString() }, actor).ok, true);

  const sent = driverMayCorrectUnsentCheck({ ...own, sentAt: NOW.toISOString() }, actor);
  assert.equal(sent.ok, false);
  if (!sent.ok) assert.equal(sent.status, 409);
  const sentDiscard = driverMayDiscardUnsentCheck({ ...own, sentAt: NOW.toISOString() }, actor);
  assert.equal(sentDiscard.ok, false);

  const stolen = driverMayCorrectUnsentCheck(own, other);
  assert.equal(stolen.ok, false);
  if (!stolen.ok) assert.equal(stolen.status, 403);
  const stolenDiscard = driverMayDiscardUnsentCheck(own, other);
  assert.equal(stolenDiscard.ok, false);
  if (!stolenDiscard.ok) assert.equal(stolenDiscard.status, 403);
});

test("after the photo window closes a driver may send without the missing photos", () => {
  const created = SIGNED;
  const closedAt = Date.parse(created) + DRIVER_UPLOAD_WINDOW_MS + 1;
  assert.equal(driverPhotoWindowClosed(created, closedAt), true);
  assert.equal(
    sentBlockedByMissingPhotos(false, 3, { withoutPhotos: true, windowClosed: true }),
    false
  );
  assert.equal(
    sentBlockedByMissingPhotos(false, 3, { withoutPhotos: true, windowClosed: false }),
    true
  );

  const local = failedItem({
    lastError: "This check still needs its photos before it can be sent.",
    dispatcherName: "Bell",
    serverReportId: "report-bonnie",
    createdAt: created,
  });
  const localRows = buildMyCheckRows({
    outbox: [local],
    local: [],
    remote: [],
    now: new Date(closedAt),
  });
  assert.equal(localRows[0]?.canSendWithoutPhotos, true);

  const remote = annotateUnsentReport(report({ createdAt: created, photos: [] }), STEPS, closedAt);
  const remoteRows = buildMyCheckRows({
    outbox: [],
    local: [],
    remote: [remote],
    now: new Date(closedAt),
  });
  assert.equal(remoteRows[0]?.canSendWithoutPhotos, true);
  assert.equal(remoteRows[0]?.canFix, false);
});

test("office archive clears the matching local outbox row", async () => {
  const item = failedItem({
    serverReportId: "report-bonnie",
    dispatcherName: "Bell",
    lastError: "Failed to save photo",
  });
  const { remove } = reconcileOutboxWithServer(
    [item],
    [{ id: "report-bonnie", archivedAt: NOW.toISOString() }]
  );
  assert.deepEqual(remove.map((row) => row.id), [item.id]);

  const deleted: string[] = [];
  const reports = await loadServerReportsForOutbox(
    [item],
    async () => [],
    async (id) => ({ id, archivedAt: NOW.toISOString() })
  );
  const gone = await removeSentOutboxItems([item], reports, {
    deleteOutbox: async (id) => {
      deleted.push(id);
    },
    deleteDraft: async (id) => {
      deleted.push(id);
    },
  });
  assert.equal(gone.length, 1);
  assert.deepEqual(deleted, [item.id, DRAFT_ID]);
});

test("discard is limited to the driver's own unsent check, and a new check can still start", () => {
  const rows = buildMyCheckRows({
    outbox: [failedItem({ dispatcherName: "Bell", lastError: "Driver signature is required" })],
    local: [],
    remote: [
      report({
        id: "sent-1",
        sentAt: NOW.toISOString(),
        createdAt: NOW.toISOString(),
      }),
    ],
    now: NOW,
  });
  const unsent = rows.find((row) => row.unfinished);
  const sent = rows.find((row) => row.id === "sent-1");
  assert.equal(unsent?.canDiscard, true);
  assert.equal(sent?.canDiscard, undefined);
  assert.match(UNSENT_NEW_CHECK_NOTE, /does not stop you from starting a new check/);

  const choice = chooseCheckoutDraft({
    baseId: "cr-company-vehicle-8-check_out-bonnie",
    drafts: [{ id: DRAFT_ID, updatedAt: SIGNED, signedAt: SIGNED }],
    waitingDraftIds: [DRAFT_ID],
    now: NOW,
  });
  assert.notEqual(choice.id, DRAFT_ID);
  assert.equal(choice.reuseContent, false);

  const fromServer = checkoutDraftFromReport(report(), "user-bonnie");
  assert.equal(fromServer.serverReportId, "report-bonnie");
  assert.equal(fromServer.idempotencyKey, report().idempotencyKey);
  assert.equal(localUnsentReason("Driver signature is required")?.includes("signature"), true);
  assert.equal(serverUnsentReason(report({ signatureDataUrl: "" }), STEPS, NOW.getTime()).includes("signature") || serverUnsentReason(report({ photos: [] }), STEPS, NOW.getTime()).includes("photo"), true);
});
