import assert from "node:assert/strict";
import test from "node:test";
import { chooseCheckoutDraft, draftIsPreviousPacificDay } from "./checkout-draft-day.ts";
import {
  deliverOutboxItem,
  idempotencyKeyForCheck,
  mergeOutboxAttempt,
  type CheckoutOutboxItem,
} from "./checkout-idempotency.ts";
import { missingCheckoutFieldsError } from "./checkout-missing.ts";
import {
  applyCheckoutHeaderFix,
  DISPATCHER_REQUIRED_MESSAGE,
  dispatcherNameError,
  headerFixCreateReadiness,
  headerFixFieldsForQueuedCheck,
  headerFixValuesError,
  missingCheckoutHeaderFixFields,
  queuedCheckNeedsHeaderFix,
} from "./checkout-header-fix.ts";
import { buildMyCheckRows } from "./my-check-rows.ts";

const THIS_MORNING = new Date("2026-12-20T16:00:00.000Z");
const YESTERDAY_SIGNED = "2026-12-19T18:00:00.000Z";
const TODAY_SIGNED = "2026-12-20T16:10:00.000Z";
const DRAFT_ID = "cr-company-vehicle-8-check_out-bonnie-2026-12-19";
const PHOTOS = [{ angle: "front", dataUrl: "data:image/jpeg;base64,front", capturedAt: YESTERDAY_SIGNED }];
const SIGNATURE = "data:image/png;base64,sig";

function failedItem(overrides: Partial<CheckoutOutboxItem> = {}): CheckoutOutboxItem {
  const signedAt = overrides.signedAt ?? YESTERDAY_SIGNED;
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
    dispatcherName: "",
    type: "check_out",
    signatureDataUrl: SIGNATURE,
    signedAt,
    photos: PHOTOS,
    lastError: missingCheckoutFieldsError(["dispatcher"]),
    lastStatus: 400,
    permanent: true,
    ...overrides,
  };
}

function failedDraft(overrides: Record<string, unknown> = {}) {
  return {
    id: DRAFT_ID,
    dispatcherName: "",
    make: "Ford",
    model: "Transit",
    year: "2018",
    unitNumber: "8",
    photos: { front: PHOTOS[0].dataUrl },
    signatureDataUrl: SIGNATURE,
    signedAt: YESTERDAY_SIGNED,
    updatedAt: YESTERDAY_SIGNED,
    ...overrides,
  };
}

test("a queued Return with no dispatcher does not ask for a header fix", () => {
  const item = failedItem({
    type: "check_in",
    lastError: undefined,
    dispatcherName: "",
  });
  assert.equal(queuedCheckNeedsHeaderFix(item), false);
  assert.deepEqual(headerFixFieldsForQueuedCheck(item), []);
  assert.equal(
    headerFixCreateReadiness({
      companyId: item.companyId,
      vehicleId: item.vehicleId,
      unitNumber: item.unitNumber,
      make: item.make,
      model: item.model,
      driverName: item.driverName,
      dispatcherName: "",
      year: item.year,
      odometer: item.odometer,
      type: "check_in",
    }).ok,
    true
  );
});

test("dispatcher is required before the driver continues", () => {
  assert.equal(dispatcherNameError(""), DISPATCHER_REQUIRED_MESSAGE);
  assert.equal(dispatcherNameError("   "), DISPATCHER_REQUIRED_MESSAGE);
  assert.equal(dispatcherNameError("Bell"), undefined);
  assert.match(DISPATCHER_REQUIRED_MESSAGE, /check the schedule/);
});

test("a failed check missing the dispatcher can be fixed, including an earlier-day check", () => {
  const item = failedItem();
  const draft = failedDraft();
  assert.equal(draftIsPreviousPacificDay(draft, THIS_MORNING), true);
  assert.deepEqual(missingCheckoutHeaderFixFields(item.lastError, item), ["dispatcherName"]);
  assert.equal(queuedCheckNeedsHeaderFix(item), true);
  assert.equal(headerFixValuesError(["dispatcherName"], { dispatcherName: "" }), DISPATCHER_REQUIRED_MESSAGE);

  const fixed = applyCheckoutHeaderFix({
    draft,
    item,
    values: { dispatcherName: "Bell" },
    nowIso: "2026-12-20T16:05:00.000Z",
  });
  assert.equal(fixed.draft?.dispatcherName, "Bell");
  assert.equal(fixed.item?.dispatcherName, "Bell");
  assert.equal(fixed.draft?.id, DRAFT_ID);
  assert.equal(fixed.item?.id, item.id);
  assert.equal(fixed.draft?.signedAt, YESTERDAY_SIGNED);
  assert.equal(fixed.item?.signedAt, YESTERDAY_SIGNED);
  assert.deepEqual(fixed.draft?.photos, draft.photos);
  assert.equal(fixed.draft?.signatureDataUrl, SIGNATURE);
  assert.deepEqual(fixed.item?.photos, PHOTOS);
  assert.equal(fixed.item?.signatureDataUrl, SIGNATURE);
  assert.equal(fixed.item?.permanent, false);
  assert.equal(headerFixCreateReadiness(fixed.item!).ok, true);

  const rows = buildMyCheckRows({
    outbox: [item],
    local: [],
    remote: [],
    now: THIS_MORNING,
  });
  assert.equal(rows[0]?.unfinished, true);
  assert.deepEqual(rows[0]?.headerFixFields, ["dispatcherName"]);
  assert.equal(rows[0]?.draftId, DRAFT_ID);
});

test("the queued outbox item picks up the new dispatcher for the resend", async () => {
  const item = failedItem({
    signedAt: TODAY_SIGNED,
    draftId: "cr-company-vehicle-8-check_out-bonnie-2026-12-20",
    permanent: false,
    lastError: undefined,
    lastStatus: undefined,
  });
  const created: string[] = [];
  const refused = await deliverOutboxItem(
    item,
    {
      async create(queued) {
        created.push(queued.dispatcherName);
        throw Object.assign(new Error(missingCheckoutFieldsError(["dispatcher"])), { status: 400 });
      },
      async upload() {
        throw new Error("should not upload");
      },
    },
    async () => undefined,
    Date.parse(TODAY_SIGNED)
  );
  assert.equal(refused.done, false);
  assert.deepEqual(created, [""]);

  const fixed = applyCheckoutHeaderFix({
    item: refused.item,
    values: { dispatcherName: "Bell" },
    nowIso: TODAY_SIGNED,
  });
  assert.equal(fixed.item?.dispatcherName, "Bell");
  assert.equal(fixed.item?.id, item.id);

  const resent: string[] = [];
  const sent = await deliverOutboxItem(
    fixed.item!,
    {
      async create(queued) {
        resent.push(`${queued.id}:${queued.dispatcherName}`);
        return { id: "report-bonnie" } as never;
      },
      async upload() {
        return { id: "report-bonnie" } as never;
      },
      async markSent() {
        return { id: "report-bonnie", sentAt: TODAY_SIGNED } as never;
      },
    },
    async () => undefined,
    Date.parse(TODAY_SIGNED)
  );
  assert.equal(sent.done, true);
  assert.deepEqual(resent, [`${item.id}:Bell`]);
});

test("resending a fixed check keeps the same key and does not create a duplicate", async () => {
  const item = failedItem();
  const key = item.id;
  const fixed = applyCheckoutHeaderFix({
    draft: failedDraft(),
    item,
    values: { dispatcherName: "Bell" },
    nowIso: "2026-12-20T16:05:00.000Z",
  });
  assert.equal(fixed.item?.id, key);
  assert.equal(idempotencyKeyForCheck(fixed.draft!.id, fixed.draft!.signedAt), key);

  const merged = mergeOutboxAttempt(item, {
    ...fixed.item!,
    photos: item.photos,
  });
  assert.equal(merged.id, key);
  assert.equal(merged.dispatcherName, "Bell");
  assert.equal(merged.signatureDataUrl, SIGNATURE);

  const creates: string[] = [];
  let stored = merged;
  const transport = {
    async create(queued: CheckoutOutboxItem) {
      creates.push(queued.id);
      return { id: "report-same" } as never;
    },
    async upload() {
      return { id: "report-same" } as never;
    },
    async markSent() {
      return { id: "report-same", sentAt: "2026-12-20T16:06:00.000Z" } as never;
    },
  };
  const first = await deliverOutboxItem(stored, transport, async (next) => {
    stored = next;
  }, Date.parse("2026-12-20T16:06:00.000Z"));
  assert.equal(first.done, true);
  stored = { ...stored, serverReportId: "report-same" };
  const second = await deliverOutboxItem(stored, transport, async (next) => {
    stored = next;
  }, Date.parse("2026-12-20T16:07:00.000Z"));
  assert.equal(second.done, true);
  assert.deepEqual(creates, [key]);
});

test("a stuck failed check does not block starting a new check", () => {
  const yesterday = failedDraft();
  const todayBase = "cr-company-vehicle-8-check_out-bonnie";
  const choice = chooseCheckoutDraft({
    baseId: todayBase,
    drafts: [yesterday],
    waitingDraftIds: [DRAFT_ID],
    now: THIS_MORNING,
  });
  assert.notEqual(choice.id, DRAFT_ID);
  assert.equal(choice.reuseContent, false);
  assert.deepEqual(choice.deleteDraftIds, []);

  const sameDayWaiting = chooseCheckoutDraft({
    baseId: todayBase,
    drafts: [
      {
        id: `${todayBase}-2026-12-20`,
        updatedAt: TODAY_SIGNED,
        signedAt: TODAY_SIGNED,
      },
    ],
    waitingDraftIds: [`${todayBase}-2026-12-20`],
    now: THIS_MORNING,
  });
  assert.notEqual(sameDayWaiting.id, `${todayBase}-2026-12-20`);
  assert.equal(sameDayWaiting.reuseContent, false);
});
