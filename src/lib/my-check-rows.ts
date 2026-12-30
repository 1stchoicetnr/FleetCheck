import { previousDayOutboxMessage } from "./checkout-draft-day";
import { checkoutFixHref } from "./checkout-missing";
import {
  headerFixFieldsForQueuedCheck,
  type HeaderFixField,
} from "./checkout-header-fix";
import { serverFixDraftId } from "./checkout-driver-fix";
import { reconcileOutboxWithServer, type ServerCheckStatus } from "./checkout-reconcile";
import { isBeforeRolloutSlate } from "./rollout-slate";
import { driverUnitWithPlate } from "./driver-unit";
import {
  localUnsentReason,
  photoWindowClosedForCheck,
} from "./my-check-failure";
import { driverPhotoWindowClosed } from "./photo-window";

export interface MyCheckOutbox {
  id: string;
  draftId?: string;
  serverReportId?: string;
  unitNumber: string;
  plate?: string;
  year: number;
  make: string;
  model: string;
  dispatcherName?: string;
  lastError?: string;
  odometer?: number;
  createdAt: string;
  signedAt?: string;
  capturedAt?: string;
  photos?: Array<{ capturedAt?: string }>;
  type?: string;
}

export interface MyCheckSource extends ServerCheckStatus {
  unitNumber?: string;
  plate?: string;
  year?: number;
  make?: string;
  model?: string;
  createdAt: string;
  archivedAt?: string;
  unsentReason?: string;
  missingPhotoNames?: string[];
  type?: string;
}

export interface MyCheckRow {
  id: string;
  title: string;
  detail: string;
  createdAt: string;
  sentAt?: string;
  localOnly?: boolean;
  unfinished?: boolean;
  archivedAt?: string;
  /** Shown when this phone still has yesterday's check. */
  note?: string;
  /** Draft on this phone, so a failed check can be fixed without starting over. */
  draftId?: string;
  dispatcherName?: string;
  headerFixFields?: HeaderFixField[];
  /** Why this unsent check is still waiting. */
  failureReason?: string;
  /** Opens the same check so the driver can fill in what is missing. */
  fixHref?: string;
  canFix?: boolean;
  canDiscard?: boolean;
  canSendWithoutPhotos?: boolean;
  photoWindowClosed?: boolean;
  missingPhotoNames?: string[];
  serverReportId?: string;
  outboxId?: string;
}

/**
 * Outbox rows whose server report is already sent are left out, so the server
 * row shows as Sent. A check still waiting on this phone stays unfinished.
 */
export function buildMyCheckRows(input: {
  outbox: MyCheckOutbox[];
  local: MyCheckSource[];
  remote: MyCheckSource[];
  now?: Date;
}): MyCheckRow[] {
  const now = input.now ?? new Date();
  const { keep } = reconcileOutboxWithServer(input.outbox, input.remote);
  const byId = new Map<string, MyCheckRow>();
  const waitingIds = new Set<string>();
  for (const item of keep) {
    waitingIds.add(item.id);
    if (item.serverReportId) waitingIds.add(item.serverReportId);
    const headerFixFields = headerFixFieldsForQueuedCheck(item);
    const failureReason = localUnsentReason(item.lastError);
    const windowClosed = photoWindowClosedForCheck(item.createdAt, now.getTime());
    const missingPhotos = /needs its photos|missing photos?|closed for new photos/i.test(
      item.lastError ?? ""
    );
    byId.set(item.serverReportId || item.id, {
      id: item.serverReportId || item.id,
      title: driverUnitWithPlate(item.unitNumber, item.plate),
      detail: `${item.year} ${item.make} ${item.model}`,
      createdAt: item.createdAt,
      localOnly: !item.serverReportId,
      unfinished: true,
      note: previousDayOutboxMessage(item, now) ?? undefined,
      draftId: item.draftId,
      dispatcherName: item.dispatcherName,
      headerFixFields: headerFixFields.length > 0 ? headerFixFields : undefined,
      failureReason,
      fixHref: item.draftId ? checkoutFixHref(item.draftId, item.lastError, item.odometer) : undefined,
      canFix: Boolean(item.draftId),
      canDiscard: true,
      canSendWithoutPhotos: windowClosed && missingPhotos,
      photoWindowClosed: windowClosed,
      serverReportId: item.serverReportId,
      outboxId: item.id,
    });
  }
  for (const report of input.local) {
    if (byId.has(report.id)) continue;
    byId.set(report.id, rowFromReport(report, now));
  }
  for (const report of input.remote) {
    if (waitingIds.has(report.id)) continue;
    byId.set(report.id, rowFromReport(report, now));
  }
  const remoteIds = new Set(input.remote.map((report) => report.id));
  return Array.from(byId.values())
    .filter((row) => {
      if (row.archivedAt) return false;
      if (remoteIds.has(row.id)) return true;
      return !isBeforeRolloutSlate(row.createdAt);
    })
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

function rowFromReport(report: MyCheckSource, now = new Date()): MyCheckRow {
  const unsent = !report.sentAt && !report.archivedAt;
  const windowClosed = driverPhotoWindowClosed(report.createdAt, now.getTime());
  const missingPhotoNames = report.missingPhotoNames;
  const missingPhotos = Boolean(missingPhotoNames && missingPhotoNames.length > 0);
  const draftId = unsent ? serverFixDraftId(report.id) : undefined;
  return {
    id: report.id,
    title: driverUnitWithPlate(report.unitNumber, report.plate),
    detail: `${report.year ?? ""} ${report.make ?? ""} ${report.model ?? ""}`.trim(),
    createdAt: report.createdAt,
    sentAt: report.sentAt || undefined,
    archivedAt: report.archivedAt,
    unfinished: unsent || undefined,
    failureReason: unsent ? report.unsentReason : undefined,
    missingPhotoNames: unsent ? missingPhotoNames : undefined,
    draftId,
    fixHref:
      unsent && draftId
        ? checkoutFixHref(
            draftId,
            missingPhotos
              ? windowClosed
                ? "This checkout is closed for new photos. Ask the office."
                : "This check still needs its photos before it can be sent."
              : report.unsentReason,
            undefined
          )
        : undefined,
    canFix: unsent && !(missingPhotos && windowClosed),
    canDiscard: unsent || undefined,
    canSendWithoutPhotos: unsent && windowClosed && missingPhotos,
    photoWindowClosed: unsent ? windowClosed : undefined,
    serverReportId: unsent ? report.id : undefined,
  };
}
