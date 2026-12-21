import assert from "node:assert/strict";
import test from "node:test";
import {
  deliverOutboxItem,
  failureDelay,
  isPermanentOutboxError,
  scheduleOutboxFailure,
  STORAGE_DOWN_BACKOFF_MS,
  type CheckoutOutboxItem,
  type OutboxTransport,
} from "./checkout-idempotency.ts";
import { isDriverFixableOutboxError, missingCheckoutFieldsError } from "./checkout-missing.ts";
import { driverUploadMessage } from "./delivery-status.ts";
import { outboxHeadline, outboxLines } from "./outbox-summary.ts";
import { ASHLEY_SLACK_DM } from "./ashley-slack.ts";
import {
  blobFailureReason,
  isBlobStorageDown,
  PHOTO_STORAGE_DOWN_CODE,
  PHOTO_STORAGE_DRIVER_COPY,
  photoStorageClientBody,
  toPhotoStorageDownError,
} from "./photo-storage-down.ts";
import {
  deliverPhotoStorageAlert,
  notifyPhotoStorageDown,
  PHOTO_STORAGE_ALERT_COOLDOWN_MS,
  PHOTO_STORAGE_ALERT_PENDING_MS,
  photoStorageAlertText,
  type PhotoStorageAlertMark,
} from "./photo-storage-alert.ts";
import type { CheckoutReport } from "./types.ts";

const COPY =
  "Photo storage is down right now. Your check is saved on this phone and will send automatically. Don't redo it.";

function item(overrides: Partial<CheckoutOutboxItem> = {}): CheckoutOutboxItem {
  return {
    id: "chk-storage-down",
    draftId: "draft-unit-11",
    attempts: 0,
    nextAttemptAt: new Date(0).toISOString(),
    createdAt: "2026-11-06T14:27:00.000Z",
    uploadedTokens: {},
    companyId: "company-rad-cab",
    vehicleId: "vehicle-11",
    unitNumber: "11",
    year: 2016,
    make: "Chrysler",
    model: "200",
    odometer: 100,
    driverName: "Ken Taylor",
    dispatcherName: "Office",
    type: "check_out",
    photos: [
      { angle: "front", dataUrl: "data:image/jpeg;base64,AAAA", capturedAt: "2026-11-06T14:27:00.000Z" },
    ],
    ...overrides,
  };
}

test("a suspended blob store becomes a 503, never a 403", () => {
  assert.equal(PHOTO_STORAGE_DRIVER_COPY, COPY);
  const suspended = Object.assign(new Error("This store has been suspended."), {
    name: "BlobStoreSuspendedError",
    status: 403,
  });
  assert.equal(isBlobStorageDown(suspended), true);
  assert.equal(blobFailureReason(suspended), "This store has been suspended");
  assert.equal(
    blobFailureReason(new Error("This store has been suspended. vercel_blob_rw_secret https://blob.example/t")),
    "This store has been suspended"
  );
  const down = toPhotoStorageDownError(suspended);
  assert.equal(down?.status, 503);
  assert.equal(down?.code, PHOTO_STORAGE_DOWN_CODE);
  assert.equal(down?.message, COPY);
  const body = photoStorageClientBody(suspended);
  assert.deepEqual(body, { status: 503, error: COPY, code: PHOTO_STORAGE_DOWN_CODE });
  assert.notEqual(body?.status, 403);

  assert.equal(
    isBlobStorageDown(
      Object.assign(new Error("Access denied, please provide a valid token for this resource."), {
        name: "BlobAccessError",
        status: 403,
      })
    ),
    false
  );
  assert.equal(photoStorageClientBody(new Error("Photo must be an image upload")), null);
  assert.equal(isBlobStorageDown(Object.assign(new Error("blob 503"), { statusCode: 503 })), true);
  assert.equal(
    isBlobStorageDown(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } })),
    true
  );
  assert.equal(
    isBlobStorageDown(
      Object.assign(new Error("The blob service is currently not available. Please try again."), {
        name: "BlobServiceNotAvailable",
      })
    ),
    true
  );
});

test("photo storage down stays queued, waits minutes, and does not ask the driver to fix it", async () => {
  const now = 1_000_000;
  const calls: string[] = [];
  const transport: OutboxTransport = {
    async create() {
      return { id: "r1" } as CheckoutReport;
    },
    async upload() {
      calls.push("upload");
      throw Object.assign(new Error(COPY), { status: 503 });
    },
    async markSentWithoutPhotos() {
      calls.push("without");
      throw new Error("must not send without photos");
    },
  };
  const result = await deliverOutboxItem(item({ serverReportId: "r1" }), transport, async () => {}, now);
  assert.equal(result.done, false);
  assert.equal(result.item.permanent, false);
  assert.equal(result.item.sentWithoutPhotos, undefined);
  assert.equal(result.item.lastStatus, 503);
  assert.equal(Date.parse(result.item.nextAttemptAt) - now, STORAGE_DOWN_BACKOFF_MS[0]);
  assert.equal(failureDelay(0, false), 5_000);
  assert.equal(failureDelay(1, false), 10_000);
  assert.equal(failureDelay(4, false), 60_000);
  assert.equal(failureDelay(0, false, true), 3 * 60_000);
  assert.equal(failureDelay(1, false, true), 5 * 60_000);
  assert.equal(failureDelay(8, false, true), 10 * 60_000);
  assert.equal(isPermanentOutboxError(503, COPY), false);
  assert.equal(isPermanentOutboxError(400, "Missing required checkout fields: dispatcher"), true);
  assert.equal(driverUploadMessage(COPY), COPY);
  assert.equal(driverUploadMessage(PHOTO_STORAGE_DOWN_CODE), COPY);
  assert.equal(isDriverFixableOutboxError(result.item.lastError), false);

  const lines = outboxLines([result.item], { signedIn: true, role: "driver" });
  assert.equal(lines[0]?.problem, COPY);
  assert.equal(lines[0]?.fixHref, undefined);
  assert.equal(lines[0]?.kind, "storage");
  assert.equal(outboxHeadline(lines, true), COPY);

  const fixable = scheduleOutboxFailure(
    item(),
    Object.assign(new Error(missingCheckoutFieldsError(["dispatcher"])), { status: 400 }),
    now
  );
  assert.equal(fixable.permanent, true);
  assert.equal(
    outboxLines([fixable], { signedIn: true, role: "driver" })[0]?.fixHref,
    "/checkout/draft-unit-11?fix=header"
  );
  assert.deepEqual(calls, ["upload"]);
});

test("ashley is told once per storage incident, not once per phone retry", async () => {
  const reason = "This store has been suspended";
  assert.match(photoStorageAlertText(reason), /Inspekt photo storage is failing \(Vercel Blob says: This store has been suspended\)/);
  assert.match(photoStorageAlertText(reason), /Drivers' checks are saved on their phones and will resend/);

  let mark: PhotoStorageAlertMark | undefined;
  const sent: string[] = [];
  const now = 10_000_000;
  const first = await deliverPhotoStorageAlert({
    reason,
    now,
    read: async () => mark,
    write: async (next) => {
      mark = next;
    },
    send: async (text) => {
      sent.push(text);
    },
  });
  const second = await deliverPhotoStorageAlert({
    reason,
    now: now + 60_000,
    read: async () => mark,
    write: async (next) => {
      mark = next;
    },
    send: async (text) => {
      sent.push(text);
    },
  });
  assert.equal(first, "sent");
  assert.equal(second, "skipped");
  assert.equal(sent.length, 1);

  mark = { at: now, sent: false };
  const duringPending = await deliverPhotoStorageAlert({
    reason,
    now: now + PHOTO_STORAGE_ALERT_PENDING_MS - 1,
    read: async () => mark,
    write: async (next) => {
      mark = next;
    },
    send: async () => {
      throw new Error("should not send during the pending window");
    },
  });
  assert.equal(duringPending, "skipped");

  let retried = 0;
  await deliverPhotoStorageAlert({
    reason,
    now: now + PHOTO_STORAGE_ALERT_PENDING_MS,
    read: async () => mark,
    write: async (next) => {
      mark = next;
    },
    send: async () => {
      retried += 1;
    },
  });
  assert.equal(retried, 1);

  mark = { at: now, sent: true };
  const cooled = await deliverPhotoStorageAlert({
    reason,
    now: now + PHOTO_STORAGE_ALERT_COOLDOWN_MS,
    read: async () => mark,
    write: async (next) => {
      mark = next;
    },
    send: async (text) => {
      sent.push(text);
    },
  });
  assert.equal(cooled, "sent");
  assert.equal(sent.length, 2);

  const posts: Array<{ channel?: string; text?: string }> = [];
  const result = await notifyPhotoStorageDown(reason, {
    now,
    token: "xoxb-test-token",
    read: async () => undefined,
    write: async () => undefined,
    fetchImpl: async (_url, init) => {
      posts.push(JSON.parse(String(init?.body)) as { channel?: string; text?: string });
      return { ok: true, status: 200, text: async () => "{}" };
    },
  });
  assert.equal(result, "sent");
  assert.equal(posts[0]?.channel, ASHLEY_SLACK_DM);
  assert.equal(posts[0]?.channel, "DHPKVTEBD");
  assert.match(posts[0]?.text ?? "", /Vercel Blob says: This store has been suspended/);
});
