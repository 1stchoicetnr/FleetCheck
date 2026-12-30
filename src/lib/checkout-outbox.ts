"use client";

import {
  correctDriverCheckoutReport,
  createCheckoutReport,
  discardDriverCheckoutReport,
  fetchCheckoutReport,
  fetchDriverCheckoutReport,
  fetchMyChecks,
  markCheckoutSent,
  uploadCheckoutPhotos,
} from "./checkout-api";
import {
  CheckoutOutboxItem,
  deliverOutboxItem,
  idempotencyKeyForCheck,
  mergeOutboxAttempt,
  originalDriverFields,
  OutboxPhoto,
  outboxPhoto,
  releaseOutboxForRetry,
  replacedOutboxIds,
} from "./checkout-idempotency";
import { loadServerReportsForOutbox, removeSentOutboxItems } from "./checkout-reconcile";
import {
  deleteCheckoutDraft,
  deleteCheckoutOutboxItem,
  saveCheckoutReport,
  getCheckoutDraft,
  getCheckoutOutboxItem,
  getCheckoutReportById,
  getPendingSyncCount,
  listCheckoutOutbox,
  saveCheckoutDraft,
  saveCheckoutOutboxItem,
} from "./storage";
import {
  applyCheckoutHeaderFix,
  headerFixFieldsForQueuedCheck,
  headerFixValuesError,
  type HeaderFixValues,
} from "./checkout-header-fix";
import { saveLastDispatcherName } from "./checkout-prefs";
import { dispatcherRequiredFor } from "./quick-return";
import type { CheckoutDraft, CheckoutReport, CheckoutType, PhotoAngle, PhotoFlagState } from "./types";
import {
  checkoutDraftFromOutbox,
  checkoutDraftFromReport,
  driverCorrectionFromDraft,
  inspectionAnswersChanged,
} from "./checkout-driver-fix";
import type { CheckoutInspectionForm } from "./inspection-form";
import { registerCheckoutBackgroundSync } from "./checkout-flush";
import { driverUploadMessage } from "./delivery-status";
import { draftMatchesVehicle } from "./checkout-draft-day";
import { compressUploadPhoto } from "./utils";
import { isSendablePhoto } from "./canvas-safe";

let flushing: Promise<number> | null = null;
let askedPersist = false;

/** Ask the browser not to clear this phone's waiting checks when storage runs low. */
function askPersistentStorage() {
  if (askedPersist || typeof navigator === "undefined") return;
  askedPersist = true;
  void navigator.storage?.persist?.().catch(() => false);
}
/**
 * Checks being sent right now. The background retry runs every 15 seconds while
 * the Send screen uploads, so without this both could upload the same check at once.
 */
const inFlight = new Set<string>();

function transport() {
  return {
    create(item: CheckoutOutboxItem) {
      return createCheckoutReport({
        companyId: item.companyId,
        vehicleId: item.vehicleId,
        unitNumber: item.unitNumber,
        plate: item.plate,
        year: item.year,
        make: item.make,
        model: item.model,
        odometer: item.odometer,
        driverName: item.driverName,
        dispatcherName: item.dispatcherName,
        type: item.type,
        inspectionForm: item.inspectionForm,
        signatureDataUrl: item.signatureDataUrl,
        signedAt: item.signedAt,
        idempotencyKey: item.id,
        mileageConfirmed: item.mileageConfirmed,
        unitSticker: item.unitSticker,
        ...originalDriverFields(item),
      });
    },
    upload(reportId: string, photos: OutboxPhoto[]) {
      return uploadCheckoutPhotos(reportId, photos);
    },
    markSent(reportId: string) {
      return markCheckoutSent(reportId);
    },
    markSentWithoutPhotos(reportId: string) {
      return markCheckoutSent(reportId, { withoutPhotos: true });
    },
  };
}

/** What the upload banner lists: one line per check still on this phone. */
export async function listOutboxForBanner(): Promise<CheckoutOutboxItem[]> {
  return listCheckoutOutbox();
}

/**
 * Office, Manager or Owner removes a stuck check from this phone. The photos on
 * this phone are lost, so the banner asks first. A check already on the server
 * stays there.
 */
export async function clearCheckoutOutboxItem(id: string): Promise<number> {
  if (inFlight.has(id)) throw new Error("This check is uploading right now. Try again in a moment.");
  const item = await getCheckoutOutboxItem(id);
  await deleteCheckoutOutboxItem(id);
  if (item?.draftId) await deleteCheckoutDraft(item.draftId);
  console.info(
    `[outbox] cleared item=${id} server=${item?.serverReportId ?? "none"} unit=${item?.unitNumber ?? "?"}`
  );
  return getPendingSyncCount();
}

/**
 * Save the missing header on the draft and the queued copy, then send that same
 * check. The outbox key, photos, and signature stay as they are.
 */
export async function fixQueuedCheckoutHeader(
  draftId: string,
  values: HeaderFixValues
): Promise<{ error?: string }> {
  const items = await listCheckoutOutbox();
  const item = items.find((row) => row.draftId === draftId);
  const draft = await getCheckoutDraft(draftId);
  if (!item && !draft) return { error: "This check is no longer on this phone." };
  const fields = headerFixFieldsForQueuedCheck(
    item ?? {
      lastError: "Missing required checkout fields: dispatcher",
      dispatcherName: draft?.dispatcherName,
      make: draft?.make,
      model: draft?.model,
      year: draft?.year,
      unitNumber: draft?.unitNumber,
      odometer: draft?.odometer,
      type: draft?.type,
    }
  );
  const fallbackFields =
    fields.length > 0
      ? fields
      : dispatcherRequiredFor(item?.type ?? draft?.type)
        ? (["dispatcherName"] as const)
        : [];
  if (fallbackFields.length === 0) return {};
  const problem = headerFixValuesError([...fallbackFields], {
    dispatcherName: values.dispatcherName ?? item?.dispatcherName ?? draft?.dispatcherName,
    make: values.make ?? item?.make ?? draft?.make,
    model: values.model ?? item?.model ?? draft?.model,
    year: values.year ?? (item ? String(item.year) : draft?.year),
    unitNumber: values.unitNumber ?? item?.unitNumber ?? draft?.unitNumber,
    odometer: values.odometer ?? item?.odometer ?? draft?.odometer,
  });
  if (problem) return { error: problem };
  const fixed = applyCheckoutHeaderFix({
    draft,
    item,
    values,
    nowIso: new Date().toISOString(),
  });
  if (fixed.draft) await saveCheckoutDraft(fixed.draft);
  if (fixed.item) await saveCheckoutOutboxItem(fixed.item);
  if (fixed.item?.dispatcherName || fixed.draft?.dispatcherName) {
    saveLastDispatcherName(fixed.item?.dispatcherName || fixed.draft?.dispatcherName || "");
  }
  const reportId = fixed.item?.serverReportId ?? draft?.serverReportId;
  if (reportId) {
    await correctDriverCheckoutReport(
      reportId,
      driverCorrectionFromDraft({
        dispatcherName: fixed.item?.dispatcherName ?? fixed.draft?.dispatcherName,
        unitNumber: fixed.item?.unitNumber ?? fixed.draft?.unitNumber,
        year: fixed.item?.year ?? fixed.draft?.year,
        make: fixed.item?.make ?? fixed.draft?.make,
        model: fixed.item?.model ?? fixed.draft?.model,
        odometer: fixed.item?.odometer ?? fixed.draft?.odometer,
        inspectionForm: fixed.item?.inspectionForm ?? fixed.draft?.inspectionForm,
        signatureDataUrl: fixed.item?.signatureDataUrl ?? fixed.draft?.signatureDataUrl,
      })
    );
  }
  return {};
}

/** Put a cleared draft back from the queued outbox copy so Fix this check can open it. */
export async function restoreCheckoutDraftFromOutbox(
  draftId: string,
  driverId: string
): Promise<CheckoutDraft | undefined> {
  const existing = await getCheckoutDraft(draftId);
  if (existing) return existing;
  const items = await listCheckoutOutbox();
  const item = items.find((row) => row.draftId === draftId);
  if (!item) return undefined;
  const draft = checkoutDraftFromOutbox(item, driverId);
  await saveCheckoutDraft(draft);
  return draft;
}

/** Load an unsent server check onto this phone so the driver can fix it. */
export async function restoreCheckoutDraftFromServer(
  reportId: string,
  driverId: string
): Promise<CheckoutDraft> {
  const report =
    (await fetchDriverCheckoutReport(reportId).catch(() => null)) ??
    (await fetchCheckoutReport(reportId).catch(() => null));
  if (!report) throw new Error("This check is no longer on the server.");
  if (report.sentAt) throw new Error("This check was already sent. It cannot be changed.");
  if (report.archivedAt) throw new Error("This check was discarded.");
  const draft = checkoutDraftFromReport(report, driverId);
  await saveCheckoutDraft(draft);
  return draft;
}

/**
 * Discard the driver's own unsent check: clear the phone copy and archive the
 * matching server row. Sent checks and another driver's check are refused.
 */
export async function discardDriverUnsentCheck(input: {
  outboxId?: string;
  draftId?: string;
  serverReportId?: string;
}): Promise<number> {
  const items = await listCheckoutOutbox();
  const item =
    (input.outboxId ? items.find((row) => row.id === input.outboxId) : undefined) ??
    (input.draftId ? items.find((row) => row.draftId === input.draftId) : undefined) ??
    (input.serverReportId
      ? items.find((row) => row.serverReportId === input.serverReportId)
      : undefined);
  if (item && inFlight.has(item.id)) {
    throw new Error("This check is uploading right now. Try again in a moment.");
  }
  const reportId = input.serverReportId ?? item?.serverReportId;
  if (reportId) {
    await discardDriverCheckoutReport(reportId);
  }
  if (item) await deleteCheckoutOutboxItem(item.id);
  const draftId = input.draftId ?? item?.draftId;
  if (draftId) await deleteCheckoutDraft(draftId);
  console.info(
    `[outbox] discarded item=${item?.id ?? "none"} server=${reportId ?? "none"} draft=${draftId ?? "none"}`
  );
  return getPendingSyncCount();
}

/** After the photo window closes, send this unsent check without the missing photos. */
export async function sendCheckWithoutMissingPhotos(input: {
  outboxId?: string;
  draftId?: string;
  serverReportId?: string;
}): Promise<CheckoutReport> {
  const items = await listCheckoutOutbox();
  const item =
    (input.outboxId ? items.find((row) => row.id === input.outboxId) : undefined) ??
    (input.draftId ? items.find((row) => row.draftId === input.draftId) : undefined) ??
    (input.serverReportId
      ? items.find((row) => row.serverReportId === input.serverReportId)
      : undefined);
  let reportId = input.serverReportId ?? item?.serverReportId;
  if (!reportId && item) {
    await saveCheckoutOutboxItem(releaseOutboxForRetry(item, new Date().toISOString()));
    await flushCheckoutOutbox();
    const latest = await getCheckoutOutboxItem(item.id);
    reportId = latest?.serverReportId;
    if (!latest) {
      throw new Error("This check already sent.");
    }
  }
  if (!reportId) throw new Error("This check is not on the server yet. Finish sending first.");
  const report = await markCheckoutSent(reportId, { withoutPhotos: true });
  if (item) {
    await deleteCheckoutOutboxItem(item.id);
    await deleteCheckoutDraft(item.draftId);
  }
  await saveCheckoutReport({
    ...report,
    sentAt: report.sentAt || new Date().toISOString(),
  });
  return report;
}

/** Send waiting checks now. A stopped upload is released so Retry can try again. */
export async function retryCheckoutOutbox(): Promise<number> {
  const now = new Date().toISOString();
  const items = await listCheckoutOutbox();
  for (const item of items) {
    await saveCheckoutOutboxItem(releaseOutboxForRetry(item, now));
  }
  return flushCheckoutOutbox();
}

/**
 * Drop outbox rows the server already marked sent, and the draft with them.
 * Used when My checks opens and before each flush, so a lost success response
 * does not keep yesterday's check on this phone. This does not create a report.
 */
export async function reconcileSentCheckoutOutbox(): Promise<void> {
  const items = await listCheckoutOutbox();
  if (!items.some((item) => item.serverReportId)) return;
  const reports = await loadServerReportsForOutbox(items, fetchMyChecks, async (id) => {
    const own = await fetchDriverCheckoutReport(id).catch(() => null);
    if (own) return own;
    return fetchCheckoutReport(id);
  });
  await removeSentOutboxItems(items, reports, {
    deleteOutbox: deleteCheckoutOutboxItem,
    deleteDraft: deleteCheckoutDraft,
    beforeDelete: async (item) => {
      const report = reports.find((row) => row.id === item.serverReportId);
      if (report?.sentAt) {
        await saveCheckoutReport({ ...report, sentAt: report.sentAt });
        console.info(
          `[outbox] reconciled sent item=${item.id} server=${item.serverReportId ?? "none"} unit=${item.unitNumber}`
        );
        return;
      }
      if (report?.archivedAt) {
        console.info(
          `[outbox] reconciled archived item=${item.id} server=${item.serverReportId ?? "none"} unit=${item.unitNumber}`
        );
      }
    },
  });
}

/** Send every due outbox item. Returns how many checks are still waiting. */
export function flushCheckoutOutbox(): Promise<number> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return getPendingSyncCount();
  }
  if (!flushing) {
    flushing = runFlush().finally(() => {
      flushing = null;
    });
  }
  return flushing;
}

async function runFlush(): Promise<number> {
  await reconcileSentCheckoutOutbox();
  const items = await listCheckoutOutbox();
  const now = Date.now();
  for (const item of items) {
    if (inFlight.has(item.id)) continue;
    inFlight.add(item.id);
    let result: Awaited<ReturnType<typeof deliverOutboxItem>>;
    try {
      result = await deliverOutboxItem(item, transport(), saveCheckoutOutboxItem, now);
    } finally {
      inFlight.delete(item.id);
    }
    if (!result.done) continue;
    if (result.report) {
      await saveCheckoutReport({
        ...result.report,
        sentAt: result.report.sentAt || new Date().toISOString(),
      });
    }
    await deleteCheckoutOutboxItem(item.id);
    await deleteCheckoutDraft(item.draftId);
  }
  const left = await getPendingSyncCount();
  if (left > 0) registerCheckoutBackgroundSync();
  return left;
}

export async function submitCheckoutFromDraft(input: {
  draftId: string;
  companyId: string;
  vehicleId: string;
  unitNumber: string;
  plate?: string;
  year: number;
  make: string;
  model: string;
  odometer: number;
  driverName: string;
  /** Signed-in account doing the check. */
  driverUserId?: string;
  dispatcherName: string;
  type: CheckoutType;
  inspectionForm?: CheckoutInspectionForm;
  signatureDataUrl?: string;
  signedAt?: string;
  photos: Partial<Record<PhotoAngle, string>>;
  photoFlags?: Partial<
    Record<PhotoAngle, PhotoFlagState>
  >;
  onProgress?: (message: string, percent: number) => void;
  mileageConfirmed?: boolean;
  unitSticker?: { unit: string; confidence: number; angle?: string; overridden?: boolean; costUsd?: number };
}): Promise<
  | { state: "sent"; report: CheckoutReport }
  | { state: "saved"; pending: number; error?: string }
> {
  const capturedAt = new Date().toISOString();
  const entries = Object.entries(input.photos).filter(([angle, dataUrl]) => {
    if (!dataUrl) return false;
    if (isSendablePhoto(dataUrl)) return true;
    // An empty "data:," photo (iPhone canvas out of memory) is refused by the
    // server every time and would hold the whole check on this phone forever.
    console.info(`[outbox] skipped unusable photo angle=${angle} chars=${String(dataUrl).length}`);
    return false;
  }) as [PhotoAngle, string][];
  input.onProgress?.("Preparing photos", 5);
  const photos: OutboxPhoto[] = new Array(entries.length);
  let prepared = 0;
  let cursor = 0;
  const workers = Math.min(3, entries.length);
  async function prepareOne(): Promise<void> {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= entries.length) return;
      const [angle, dataUrl] = entries[index];
      let compressed = dataUrl;
      if (dataUrl.startsWith("data:")) {
        try {
          compressed = await compressUploadPhoto(dataUrl);
        } catch (err) {
          // An old tablet can run out of memory resizing a photo. Send the
          // original instead of failing before the check is queued.
          console.info(`[outbox] compress failed angle=${angle}`, err);
        }
      }
      const flags = input.photoFlags?.[angle];
      photos[index] = outboxPhoto(angle, compressed, capturedAt, flags);
      prepared += 1;
      input.onProgress?.(
        `Preparing photos ${prepared}/${entries.length}`,
        Math.round(5 + (prepared / Math.max(entries.length, 1)) * 25)
      );
    }
  }
  if (workers > 0) {
    await Promise.all(Array.from({ length: workers }, () => prepareOne()));
  }

  if (!draftMatchesVehicle(input.draftId, input.vehicleId)) {
    throw new Error("These photos were taken for a different unit. Start that unit's check again.");
  }

  const now = new Date().toISOString();
  const queued = await listCheckoutOutbox();
  const existingForDraft = queued.find((row) => row.draftId === input.draftId);
  const key = existingForDraft?.id ?? idempotencyKeyForCheck(input.draftId, input.signedAt);
  const signedAt = existingForDraft?.signedAt || input.signedAt;
  for (const staleId of replacedOutboxIds(queued, input.draftId, key)) {
    await deleteCheckoutOutboxItem(staleId);
  }
  const next: CheckoutOutboxItem = {
    id: key,
    draftId: input.draftId,
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now,
    uploadedTokens: {},
    companyId: input.companyId,
    vehicleId: input.vehicleId,
    unitNumber: input.unitNumber,
    plate: input.plate,
    year: input.year,
    make: input.make,
    model: input.model,
    odometer: input.odometer,
    driverName: input.driverName,
    driverUserId: input.driverUserId,
    capturedAt: signedAt || now,
    dispatcherName: input.dispatcherName,
    type: input.type,
    inspectionForm: input.inspectionForm,
    signatureDataUrl: input.signatureDataUrl,
    signedAt,
    photos,
    mileageConfirmed: input.mileageConfirmed,
    unitSticker: input.unitSticker,
  };
  const item = mergeOutboxAttempt(await getCheckoutOutboxItem(key), next);
  await saveCheckoutOutboxItem(item);
  askPersistentStorage();
  registerCheckoutBackgroundSync();

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { state: "saved", pending: await getPendingSyncCount() };
  }

  const reportId = existingForDraft?.serverReportId ?? item.serverReportId;
  if (reportId) {
    const answersChanged = inspectionAnswersChanged(
      existingForDraft?.inspectionForm,
      input.inspectionForm
    );
    if (answersChanged && !input.signatureDataUrl) {
      throw new Error("Sign again after changing the inspection answers.");
    }
    await correctDriverCheckoutReport(
      reportId,
      driverCorrectionFromDraft({
        dispatcherName: input.dispatcherName,
        unitNumber: input.unitNumber,
        year: input.year,
        make: input.make,
        model: input.model,
        odometer: input.odometer,
        inspectionForm: input.inspectionForm,
        signatureDataUrl: input.signatureDataUrl,
      })
    );
  }

  input.onProgress?.("Uploading", 35);
  // A background retry may already be sending this check. Wait for it, then
  // send whatever is left, so two uploads for one check never run at once.
  while (inFlight.has(key)) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  inFlight.add(key);
  const latest = await getCheckoutOutboxItem(key);
  const result = latest
    ? await deliverOutboxItem(
    { ...latest, nextAttemptAt: now },
    transport(),
    saveCheckoutOutboxItem,
    Date.now(),
    (uploaded, total) => {
      const percent = total === 0 ? 100 : 35 + Math.round((uploaded / total) * 65);
      input.onProgress?.(
        total === 0 ? "Sending check" : `Uploading photos ${uploaded}/${total}`,
        percent
      );
    }
  ).finally(() => {
    inFlight.delete(key);
  })
    : (inFlight.delete(key), { done: true as const, item, report: undefined });
  if (result.done) {
    if (result.report) {
      await saveCheckoutReport({
        ...result.report,
        sentAt: result.report.sentAt || new Date().toISOString(),
      });
    }
    await deleteCheckoutOutboxItem(item.id);
    await deleteCheckoutDraft(input.draftId);
    if (result.report) return { state: "sent", report: result.report };
    const report = await createCheckoutReport({
      companyId: item.companyId,
      vehicleId: item.vehicleId,
      unitNumber: item.unitNumber,
      plate: item.plate,
      year: item.year,
      make: item.make,
      model: item.model,
      odometer: item.odometer,
      driverName: item.driverName,
      dispatcherName: item.dispatcherName,
      type: item.type,
      inspectionForm: item.inspectionForm,
      signatureDataUrl: item.signatureDataUrl,
      signedAt: item.signedAt,
      idempotencyKey: item.id,
      mileageConfirmed: item.mileageConfirmed,
      unitSticker: item.unitSticker,
      ...originalDriverFields(item),
    });
    return { state: "sent", report };
  }
  // Create, photos, and mark-sent can all succeed while the response is lost.
  // If the server already has this check, drop the phone copy and say Sent.
  await reconcileSentCheckoutOutbox();
  const stillQueued = await getCheckoutOutboxItem(key);
  if (!stillQueued && result.item.serverReportId) {
    const saved = await getCheckoutReportById(result.item.serverReportId);
    if (saved?.sentAt) return { state: "sent", report: saved };
  }
  return {
    state: "saved",
    pending: await getPendingSyncCount(),
    error: result.item.lastError ? driverUploadMessage(result.item.lastError) : undefined,
  };
}
