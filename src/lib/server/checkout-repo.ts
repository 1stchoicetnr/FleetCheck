import type { VehicleOutOfService } from "@/lib/out-of-service";
import { pushReportToBilling } from "./billing-push";
import {
  mergeCompanySettings,
  parseCompanySettings,
  photoStepsForCompany,
  publicCompanySettings,
  slackWebhookOverride,
  usesClover,
  type CompanySettingsPatch,
  type PublicCompanySettings,
} from "@/lib/company-settings";
import { reportBelongsToDriver } from "@/lib/checkout-access";
import {
  checkoutCompletionStatus,
  missingRequiredPhotos,
  sentBlockedByMissingPhotos,
  slackAlreadyHasCheckout,
} from "@/lib/checkout-completion";
import { odometerForStorage } from "@/lib/odometer-input";
import { assessMileage, mileageOverrideAllowed, odometerNearEnough, readingIsImpossible } from "@/lib/odometer-range";
import { type CaptureNote } from "@/lib/capture-note";
import { unitKey } from "@/lib/photo-check";
import { displayPlate, generateId } from "@/lib/utils";
import type { UnitMoveEntry } from "@/lib/move-check";
import {
  CheckoutReport,
  Company,
  PhotoAngle,
  PhotoStep,
  VehicleKnownIssue,
  VehiclePhoto,
} from "@/lib/types";
import {
  inferPowertrain,
  inspectionFormFlagsReport,
  Powertrain,
  reviewStatusForLight,
  shouldRefreshAppResult,
  validateInspectionForm,
  withAppResult,
} from "@/lib/inspection-form";
import { earlierReports } from "@/lib/report-priors";
import { cleanDamageNote, reportHasPhotoDamage, resolveDamageNote } from "@/lib/photo-flags";
import {
  OfficeListQuery,
  officeReportPage,
  pageOfficeReports,
  toOfficeListReport,
} from "@/lib/office-list";
import {
  VEHICLE_ARCHIVED_MESSAGE,
  isVehicleArchived,
} from "@/lib/vehicle-archive";
import {
  localDeleteFleet,
  localFindVehicleByPlate,
  localFindReportByIdempotency,
  localGetReport,
  localGetVehicle,
  localInsertFleet,
  localListCompanies,
  localListFleets,
  localDeleteReport,
  localInsertUser,
  localListAlerts,
  localSetAlertsRead,
  localListUsers,
  localUpdateFleet,
  localUpdateUser,
  localDeleteAlert,
  localListReports,
  localListVehicles,
  localPatchReport,
  localMoveCheckout,
  localPutReport,
  localSetAlertArchived,
  localSetReportArchived,
  localSetVehicleArchived,
  localSetVehiclePowertrain,
  localSetVehicleService,
  localSetVehicleOutOfService,
  localUpsertVehicle,
  localGetFleetSettings,
  localReadCompanySettings,
  localSetFleetSettings,
  localWriteCompanySettings,
} from "./local-store";
import { deleteStoredPhoto, persistCheckoutPhoto } from "./photo-store";
import { recordCheckoutAlerts } from "./report-alerts";
import { qualityOverrideFields } from "@/lib/photo-override";
import { knownDamageFields } from "@/lib/known-damage";
import { damageSpotFields } from "@/lib/damage-closeup";
import { classifyStuckChecks, STUCK_LOOKBACK_DAYS, stuckPageReportSets, stuckUploadsFromReports } from "@/lib/stuck-checks";
import {
  applyCurrentlyOutToVehicles,
  latestReportsByVehicle,
  type LatestUnitReport,
} from "@/lib/currently-out";
import { alertsReady } from "@/lib/alert-timing";
import { sentMissingPhotoCount } from "@/lib/checkout-slack";
import { driverPhotoWindowClosed } from "@/lib/photo-window";
import { effectiveCheckoutSlack } from "@/lib/company-settings";
import { isGenericDriverName } from "@/lib/driver-name";
import {
  isQuickReturn,
  quickReturnFuelError,
  quickReturnInspectionForm,
  signatureRequiredFor,
} from "@/lib/quick-return";
import { notifyCheckoutReport } from "./slack-notify";
import {
  deliverCheckoutSlack,
  resendCheckoutSlack,
  slackCheckoutStatus,
  slackWebhooksFromEnv,
} from "./slack-delivery";
import { RAD_CAB_COMPANY_ID } from "@/lib/company-rules";
import {
  assertIdempotencyKey,
  followUpIdempotencyKey,
  isUniqueViolation,
  replayIsSameCheck,
} from "@/lib/checkout-idempotency";
import { photoStepsForClient, stuckReason } from "@/lib/legacy-checkout";
import { checkoutCreatedBeforeSlackCutoff } from "@/lib/slack-delivery";
import { finishDecision, type FinishDecision } from "@/lib/checkout-finish";
import { HISTORICAL_SENT_BEFORE, STUCK_UPLOAD_AFTER_MS } from "@/lib/delivery-status";
import {
  pgAssertFleetInOrg,
  pgDeleteFleet,
  pgFindVehicleByPlate,
  pgListStuckUploads,
  pgListRecentReportsForStuck,
  pgListUnsentReportsForStuck,
  pgListLatestUnarchivedReportsByVehicle,
  pgFindReportByIdempotency,
  pgGetReport,
  pgListReportsForDriver,
  pgMarkReportSent,
  pgMergeReportPhotos,
  pgUpdateReportPhotoResult,
  pgListUnsentReportIds,
  pgGetVehicle,
  pgInsertFleet,
  pgListCompanies,
  pgListFleets,
  pgDeleteAlert,
  pgDeleteReport,
  pgInsertUser,
  pgListAlerts,
  pgSetAlertsRead,
  pgListUsers,
  pgUpdateFleet,
  pgUpdateUser,
  pgListReportPage,
  pgListReports,
  pgListVehicleReports,
  pgListVehicles,
  pgMoveCheckoutReport,
  pgCheckoutSlackThread,
  pgPutReport,
  pgSetAlertArchived,
  pgSetReportArchived,
  pgSetVehicleArchived,
  pgSetVehiclePowertrain,
  pgSetVehicleService,
  pgSetVehicleOutOfService,
  pgUpsertVehicle,
  pgGetFleetSettings,
  pgReadCompanySettings,
  pgSetFleetSettings,
  pgWriteCompanySettings,
  pgDb,
} from "./postgres-store";
import { OrgAccessError } from "./org-scope";
import { sharedBackendMode } from "./shared-config";
import {
  CheckoutReportInput,
  CheckoutReviewInput,
  ListVehiclesOptions,
  SharedAppUser,
  SharedFleet,
  SharedOfficeAlert,
  SharedVehicle,
  UpsertVehicleInput,
} from "./shared-types";
import type { FleetSettings } from "@/lib/fleet-settings";

export class SharedBackendError extends Error {
  status: number;
  constructor(message: string, status = 503) {
    super(message);
    this.status = status;
  }
}

function assertConfigured() {
  const mode = sharedBackendMode();
  if (mode === "unconfigured") {
    throw new SharedBackendError(
      "Shared backend is not configured. Set DATABASE_URL (Neon / Vercel Postgres) and BLOB_READ_WRITE_TOKEN on Vercel.",
      503
    );
  }
  return mode;
}

async function assertFleet(
  mode: "postgres" | "local-dev",
  orgId: string,
  fleetId?: string | null
) {
  if (!fleetId) return;
  if (mode === "postgres") {
    await pgAssertFleetInOrg(orgId, fleetId);
    return;
  }
  const companies = await localListCompanies();
  if (!companies.some((company) => company.id === fleetId)) {
    throw new OrgAccessError();
  }
}

export async function listCompanies(orgId: string): Promise<Company[]> {
  const mode = assertConfigured();
  const companies =
    mode === "postgres" ? await pgListCompanies(orgId) : await localListCompanies();
  return companies.sort((a, b) => {
    if (a.slug === "rad-cab") return -1;
    if (b.slug === "rad-cab") return 1;
    return a.name.localeCompare(b.name);
  });
}

export async function listFleets(
  orgId: string,
  options?: { includeArchived?: boolean }
): Promise<SharedFleet[]> {
  const mode = assertConfigured();
  const includeArchived = Boolean(options?.includeArchived);
  const fleets =
    mode === "postgres"
      ? await pgListFleets(orgId, includeArchived)
      : await localListFleets(includeArchived);
  return [...fleets].sort((a, b) => a.name.localeCompare(b.name));
}

export async function createFleet(
  orgId: string,
  input: { name: string; type: string; companyId: string }
): Promise<SharedFleet> {
  const mode = assertConfigured();
  await assertFleet(mode, orgId, input.companyId);
  const fleet: SharedFleet = {
    id: generateId(),
    name: input.name.trim(),
    type: input.type,
    companyId: input.companyId,
    createdAt: new Date().toISOString(),
  };
  return mode === "postgres" ? pgInsertFleet(orgId, fleet) : localInsertFleet(fleet);
}

export async function updateFleet(
  orgId: string,
  id: string,
  patch: { name?: string; archived?: boolean }
): Promise<SharedFleet> {
  const mode = assertConfigured();
  const fleet =
    mode === "postgres"
      ? await pgUpdateFleet(orgId, id, patch)
      : await localUpdateFleet(id, patch);
  if (!fleet) throw new SharedBackendError("Fleet not found", 404);
  return fleet;
}

export async function deleteFleet(orgId: string, id: string): Promise<void> {
  const mode = assertConfigured();
  const removed = mode === "postgres" ? await pgDeleteFleet(orgId, id) : await localDeleteFleet(id);
  if (!removed) throw new SharedBackendError("Fleet not found", 404);
}

export async function listVehicles(
  orgId: string,
  companyId?: string,
  options?: ListVehiclesOptions
): Promise<SharedVehicle[]> {
  const mode = assertConfigured();
  await assertFleet(mode, orgId, companyId);
  const vehicles =
    mode === "postgres"
      ? await pgListVehicles(orgId, companyId, options)
      : await localListVehicles(companyId, options);
  return [...vehicles].sort((a, b) =>
    a.unitNumber.localeCompare(b.unitNumber, undefined, { numeric: true })
  );
}

export async function getVehicle(orgId: string, id: string): Promise<SharedVehicle | undefined> {
  const mode = assertConfigured();
  return mode === "postgres" ? pgGetVehicle(orgId, id) : localGetVehicle(id);
}

export async function findVehicleByPlate(
  orgId: string,
  companyId: string,
  plate: string
): Promise<SharedVehicle | undefined> {
  const mode = assertConfigured();
  await assertFleet(mode, orgId, companyId);
  return mode === "postgres"
    ? pgFindVehicleByPlate(orgId, companyId, plate)
    : localFindVehicleByPlate(companyId, plate);
}

export async function upsertVehicle(
  orgId: string,
  input: UpsertVehicleInput
): Promise<SharedVehicle> {
  const mode = assertConfigured();
  await assertFleet(mode, orgId, input.companyId);
  if (!input.companyId || !input.plate.trim() || !input.make.trim() || !input.model.trim()) {
    throw new SharedBackendError("Plate, make, and model are required", 400);
  }
  if (Number.isNaN(Number(input.year))) {
    throw new SharedBackendError("Year must be a number", 400);
  }
  if (input.powertrain && input.powertrain !== "ev" && input.powertrain !== "gas") {
    throw new SharedBackendError("Powertrain must be gas or ev", 400);
  }
  if (input.fleetId) {
    const fleet = (await listFleets(orgId, { includeArchived: true })).find(
      (item) => item.id === input.fleetId
    );
    if (!fleet || fleet.companyId !== input.companyId) throw new OrgAccessError();
  }
  const existing = await findVehicleByPlate(orgId, input.companyId, input.plate);
  if (existing && isVehicleArchived(existing)) {
    throw new SharedBackendError(VEHICLE_ARCHIVED_MESSAGE, 409);
  }
  return mode === "postgres" ? pgUpsertVehicle(orgId, input) : localUpsertVehicle(input);
}

export async function setVehicleArchived(
  orgId: string,
  id: string,
  archived: boolean
): Promise<SharedVehicle> {
  const mode = assertConfigured();
  const vehicle =
    mode === "postgres"
      ? await pgSetVehicleArchived(orgId, id, archived)
      : await localSetVehicleArchived(id, archived);
  if (!vehicle) {
    throw new SharedBackendError("Unit not found", 404);
  }
  return vehicle;
}

export async function setVehiclePowertrain(
  orgId: string,
  id: string,
  powertrain: Powertrain
): Promise<SharedVehicle> {
  const mode = assertConfigured();
  if (powertrain !== "ev" && powertrain !== "gas") {
    throw new SharedBackendError("Powertrain must be gas or ev", 400);
  }
  const vehicle =
    mode === "postgres"
      ? await pgSetVehiclePowertrain(orgId, id, powertrain)
      : await localSetVehiclePowertrain(id, powertrain);
  if (!vehicle) {
    throw new SharedBackendError("Unit not found", 404);
  }
  return vehicle;
}

const KNOWN_ISSUE_MAX = 1000;
const OIL_MILEAGE_MAX = 2_000_000;

export async function setVehicleService(
  orgId: string,
  id: string,
  patch: {
    knownIssue?: VehicleKnownIssue | null;
    lastOilChangeMileage?: number | null;
  }
): Promise<SharedVehicle> {
  const mode = assertConfigured();
  const next: {
    knownIssue?: VehicleKnownIssue | null;
    lastOilChangeMileage?: number | null;
  } = {};
  if (patch.knownIssue !== undefined) {
    if (patch.knownIssue === null) {
      next.knownIssue = null;
    } else {
      const text = patch.knownIssue.text?.trim() ?? "";
      if (text.length > KNOWN_ISSUE_MAX) {
        throw new SharedBackendError("Known issue is too long", 400);
      }
      if (typeof patch.knownIssue.isOpen !== "boolean") {
        throw new SharedBackendError("Known issue isOpen must be true or false", 400);
      }
      next.knownIssue = text
        ? {
            text,
            isOpen: patch.knownIssue.isOpen,
            updatedAt: patch.knownIssue.updatedAt || new Date().toISOString(),
            updatedBy: patch.knownIssue.updatedBy,
            updatedByName: patch.knownIssue.updatedByName,
          }
        : null;
    }
  }
  if (patch.lastOilChangeMileage !== undefined) {
    if (patch.lastOilChangeMileage === null) {
      next.lastOilChangeMileage = null;
    } else {
      const mileage = patch.lastOilChangeMileage;
      if (!Number.isInteger(mileage) || mileage < 0 || mileage > OIL_MILEAGE_MAX) {
        throw new SharedBackendError(
          "Oil change mileage must be a whole number from 0 to 2000000",
          400
        );
      }
      next.lastOilChangeMileage = mileage;
    }
  }
  const vehicle =
    mode === "postgres"
      ? await pgSetVehicleService(orgId, id, next)
      : await localSetVehicleService(id, next);
  if (!vehicle) throw new SharedBackendError("Unit not found", 404);
  return vehicle;
}

export async function setVehicleOutOfService(
  orgId: string,
  id: string,
  value: VehicleOutOfService | null
): Promise<SharedVehicle> {
  const mode = assertConfigured();
  const vehicle =
    mode === "postgres"
      ? await pgSetVehicleOutOfService(orgId, id, value)
      : await localSetVehicleOutOfService(id, value);
  if (!vehicle) throw new SharedBackendError("Unit not found", 404);
  return vehicle;
}

export async function listReports(
  orgId: string,
  options?: {
    includeArchived?: boolean;
  }
): Promise<CheckoutReport[]> {
  const mode = assertConfigured();
  const reports = mode === "postgres" ? await pgListReports(orgId) : await localListReports();
  if (options?.includeArchived) return reports;
  return reports.filter((report) => !report.archivedAt);
}

export async function listReportPage(orgId: string, query: OfficeListQuery) {
  const mode = assertConfigured();
  await assertFleet(mode, orgId, query.companyId);
  const { limit, offset } = officeReportPage(query);
  if (mode === "postgres") {
    const status = query.status && query.status !== "all" ? query.status : null;
    const olderThan = new Date(Date.now() - STUCK_UPLOAD_AFTER_MS).toISOString();
    const [page, stuckChecks] = await Promise.all([pgListReportPage(orgId, {
      includeArchived: query.includeArchived,
      companyId: query.companyId,
      vehicleId: query.vehicleId,
      status,
      limit,
      offset,
      vehicleIds: query.vehicleIds,
    }), pgListStuckUploads(orgId, olderThan)]);
    const stuck = stuckChecks.length;
    const published = page.reports.length
      ? publicCompanySettings(await readStoredCompanySettings(orgId))
      : null;
    return {
      ...page,
      reports: page.reports.map((report) => {
        const steps = published ? photoStepsForCompany(published, report.companyId) : undefined;
        const reason = steps ? stuckReason(report, steps) : undefined;
        const missingPhotoCount = report.sentAt ? sentMissingPhotoCount(report, steps) : 0;
        return toOfficeListReport({
          ...report,
          ...(reason ? { deliveryNote: reason } : {}),
          ...(missingPhotoCount ? { missingPhotoCount } : {}),
        });
      }),
      stuck,
      stuckChecks,
      limit,
      offset,
    };
  }
  const localReports = await localListReports();
  const local = pageOfficeReports(localReports, { ...query, limit, offset });
  const stuckChecks = stuckUploadsFromReports(localReports);
  return { ...local, stuck: stuckChecks.length, stuckChecks };
}

export async function listMyReports(
  orgId: string,
  driverName: string,
  driverUserId?: string | null
): Promise<CheckoutReport[]> {
  const mode = assertConfigured();
  const name = driverName.trim();
  if (!name && !driverUserId) return [];
  if (mode === "postgres") return pgListReportsForDriver(orgId, name, driverUserId);
  const reports = await localListReports();
  return reports
    .filter(
      (report) =>
        !report.archivedAt &&
        reportBelongsToDriver(report, { userId: driverUserId, name })
    )
    .slice(0, 30);
}

export async function confirmReportSent(
  orgId: string,
  id: string,
  options?: {
    appOrigin?: string;
    office?: boolean;
    postSlack?: boolean;
    /** Driver asked to send without the photos (their photo window is closed). */
    withoutPhotos?: boolean;
  }
): Promise<CheckoutReport> {
  const mode = assertConfigured();
  const existing = await getReport(orgId, id);
  if (!existing) throw new SharedBackendError("Checkout report not found", 404);
  if (existing.sentAt) return existing;
  const settingsDoc = await readStoredCompanySettings(orgId);
  const steps = photoStepsForClient(
    existing,
    photoStepsForCompany(publicCompanySettings(settingsDoc), existing.companyId)
  );
  const missing = missingRequiredPhotos(existing, steps);
  if (
    sentBlockedByMissingPhotos(Boolean(options?.office), missing.length, {
      withoutPhotos: options?.withoutPhotos,
      windowClosed: driverPhotoWindowClosed(existing.createdAt),
    })
  ) {
    console.log(`[checkout-sent] report=${id} result=needs-photos`);
    throw new SharedBackendError(
      "This check still needs its photos before it can be sent.",
      409
    );
  }
  if (missing.length > 0) {
    console.log(
      `[checkout-sent] report=${id} result=sent-without-photos by=${options?.office ? "office" : "driver"} missing=${missing.length} angles=${missing.join(",")}`
    );
  }
  const sentAt = new Date().toISOString();
  const ready = { ...existing, status: "complete" as const };
  const written = mode === "postgres" ? await pgMarkReportSent(orgId, id, sentAt) : sentAt;
  if (mode === "postgres" && !written) {
    throw new SharedBackendError("Could not save the sent time.", 500);
  }
  const saved =
    mode === "postgres"
      ? { ...ready, sentAt: written || sentAt }
      : await localPutReport({ ...ready, sentAt });
  const routes = effectiveCheckoutSlack(settingsDoc);
  const webhooks = slackWebhooksFromEnv(slackWebhookOverride(settingsDoc) || undefined);
  const alreadyPosted =
    mode === "postgres" &&
    slackAlreadyHasCheckout(await slackCheckoutStatus(pgDb(), orgId, id));
  const beforeCutoff = checkoutCreatedBeforeSlackCutoff(existing.createdAt);
  if (options?.postSlack === false || beforeCutoff) {
    console.log(
      `[checkout-sent] report=${id} result=${beforeCutoff ? "recorded-before-cutoff" : "recorded-without-slack"}`
    );
  } else if (mode === "postgres") {
    if (!alreadyPosted) {
      try {
        await deliverCheckoutSlack(pgDb(), saved, {
          orgId,
          route: routes[saved.companyId],
          webhooks,
          appOrigin: options?.appOrigin,
          photoSteps: steps,
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message.replace(/https?:\/\/\S+/g, "").slice(0, 180) : "";
        console.log(
          `[slack-delivery] kind=checkout report=${saved.id} attempt=0 status=retry error=${message || "delivery"}`
        );
      }
    }
  } else {
    void notifyCheckoutReport(saved, {
      route: routes[saved.companyId],
      appOrigin: options?.appOrigin,
      webhooks,
    });
  }
  // The check is sent, so its damage alerts are due now (photos landed, or sent without them).
  await recordAlertsWhenReady(orgId, saved, "sent");
  void pushReportToBilling(saved, options?.appOrigin);
  return saved;
}

/**
 * Record damage alerts once photos have landed, the check is sent, or 30
 * minutes have passed. Alert ids are per check and kind, so calling this again
 * never posts twice.
 */
export async function recordAlertsWhenReady(
  orgId: string,
  report: CheckoutReport,
  source: string
): Promise<boolean> {
  try {
    const settingsDoc = await readStoredCompanySettings(orgId);
    const steps = photoStepsForClient(
      report,
      photoStepsForCompany(publicCompanySettings(settingsDoc), report.companyId)
    );
    const missingPhotos = missingRequiredPhotos(report, steps).length;
    if (!alertsReady({ missingPhotos, sentAt: report.sentAt, createdAt: report.createdAt })) {
      return false;
    }
    await recordCheckoutAlerts(orgId, report);
    if (missingPhotos > 0) {
      console.log(`[alerts] report=${report.id} source=${source} result=recorded-without-photos missing=${missingPhotos}`);
    }
    return true;
  } catch (err) {
    console.error(`[alerts] report=${report.id} source=${source} failed:`, err);
    return false;
  }
}

/**
 * Record sent and post to Slack once the check holds every required photo,
 * reading the row fresh from the database. Safe to call from every request
 * that touches a check: it does nothing while photos are missing or once the
 * check is sent, and Slack posting is claimed once per check.
 */
export async function finishReportIfComplete(
  orgId: string,
  id: string,
  options?: { appOrigin?: string; source?: string }
): Promise<{ action: FinishDecision["action"]; report?: CheckoutReport }> {
  const source = options?.source ?? "server";
  const report = await getReport(orgId, id);
  if (!report) return { action: "skip" };
  const settingsDoc = await readStoredCompanySettings(orgId);
  const decision = finishDecision(
    report,
    photoStepsForCompany(publicCompanySettings(settingsDoc), report.companyId)
  );
  if (decision.action === "skip") return { action: "skip", report };
  if (decision.action === "wait") {
    console.log(
      `[checkout-finish] report=${id} source=${source} result=waiting missing=${decision.missing.length} angles=${decision.missing.join(",")}`
    );
    return { action: "wait", report };
  }
  const sent = await confirmReportSent(orgId, id, { appOrigin: options?.appOrigin, office: false });
  console.log(`[checkout-finish] report=${id} source=${source} result=sent`);
  return { action: "send", report: sent };
}

const SWEEP_AFTER_MS = 5 * 60 * 1000;
const SWEEP_LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;
/** Checks with no Slack checkout post are swept back this far (bounded by HISTORICAL_SENT_BEFORE). */
const SWEEP_NO_SLACK_LOOKBACK_MS = 21 * 24 * 60 * 60 * 1000;

/**
 * Safety net for checks the phone never finished sending. Any check older than
 * 5 minutes with every required photo stored (or a red precheck) and no sent
 * time is marked sent. Slack is posted only when the check was created after
 * the backlog cutoff; an older one is recorded as handled and not posted.
 * Slack posting is idempotent, so a check already in Slack is not posted twice.
 * Checks still missing photos are left alone and logged with the missing angles.
 */
export async function sweepUnsentReports(
  orgId: string,
  options?: { appOrigin?: string; limit?: number }
): Promise<{ checked: number; sent: number; missingPhotos: number }> {
  const mode = assertConfigured();
  if (mode !== "postgres") return { checked: 0, sent: 0, missingPhotos: 0 };
  const now = Date.now();
  const olderThan = new Date(now - SWEEP_AFTER_MS).toISOString();
  const floor = Date.parse(HISTORICAL_SENT_BEFORE);
  const lookback = Math.max(now - SWEEP_LOOKBACK_MS, floor);
  const noSlackLookback = Math.max(now - SWEEP_NO_SLACK_LOOKBACK_MS, floor);
  const ids = await pgListUnsentReportIds(
    orgId,
    olderThan,
    new Date(lookback).toISOString(),
    options?.limit ?? 10,
    new Date(noSlackLookback).toISOString()
  );
  if (ids.length === 0) return { checked: 0, sent: 0, missingPhotos: 0 };
  const settingsDoc = await readStoredCompanySettings(orgId);
  const published = publicCompanySettings(settingsDoc);
  let sent = 0;
  let missingPhotos = 0;
  for (const id of ids) {
    const report = await pgGetReport(orgId, id);
    if (!report || report.sentAt || report.archivedAt) continue;
    const missing = missingRequiredPhotos(
      report,
      photoStepsForClient(report, photoStepsForCompany(published, report.companyId))
    );
    if (missing.length > 0) {
      missingPhotos += 1;
      console.log(`[checkout-sweep] report=${id} result=missing-photos angles=${missing.join(",")}`);
      // Photos never came: damage alerts go out after 30 minutes anyway.
      await recordAlertsWhenReady(orgId, report, "sweep-timeout");
      continue;
    }
    try {
      const postSlack = !checkoutCreatedBeforeSlackCutoff(report.createdAt);
      await confirmReportSent(orgId, id, {
        appOrigin: options?.appOrigin,
        office: false,
        postSlack,
      });
      sent += 1;
      console.log(
        `[checkout-sweep] report=${id} result=sent slack=${postSlack ? "post" : "skip-before-cutoff"}`
      );
    } catch (err) {
      console.log(
        `[checkout-sweep] report=${id} result=failed ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  return { checked: ids.length, sent, missingPhotos };
}

/** Owner action. Does not post again when Slack already has the check. */
export async function resendReportToSlack(
  orgId: string,
  id: string,
  options?: { appOrigin?: string }
): Promise<"sent" | "already_sent" | "failed" | "dead" | "skipped"> {
  const mode = assertConfigured();
  const existing = await getReport(orgId, id);
  if (!existing) throw new SharedBackendError("Checkout report not found", 404);
  if (existing.companyId !== RAD_CAB_COMPANY_ID) return "skipped";
  if (mode !== "postgres") return "skipped";
  const settingsDoc = await readStoredCompanySettings(orgId);
  const routes = effectiveCheckoutSlack(settingsDoc);
  const webhooks = slackWebhooksFromEnv(slackWebhookOverride(settingsDoc) || undefined);
  return resendCheckoutSlack(pgDb(), existing, {
    orgId,
    route: routes[existing.companyId],
    webhooks,
    appOrigin: options?.appOrigin,
    photoSteps: photoStepsForClient(
      existing,
      photoStepsForCompany(publicCompanySettings(settingsDoc), existing.companyId)
    ),
  });
}

export async function getReport(orgId: string, id: string): Promise<CheckoutReport | undefined> {
  const mode = assertConfigured();
  return mode === "postgres" ? pgGetReport(orgId, id) : localGetReport(id);
}

export async function saveReport(orgId: string, report: CheckoutReport): Promise<CheckoutReport> {
  const mode = assertConfigured();
  return mode === "postgres" ? pgPutReport(orgId, report) : localPutReport(report);
}

export async function moveReportToVehicle(
  orgId: string,
  input: {
    reportId: string;
    targetVehicleId: string;
    entry: UnitMoveEntry;
    alertLabel: string;
    digestLabel: string;
  }
): Promise<CheckoutReport> {
  const mode = assertConfigured();
  const moved =
    mode === "postgres"
      ? await pgMoveCheckoutReport(orgId, {
          reportId: input.reportId,
          targetVehicleId: input.targetVehicleId,
          moveEntryJson: JSON.stringify([input.entry]),
          alertLabel: input.alertLabel,
          digestLabel: input.digestLabel,
        })
      : Boolean(
          await localMoveCheckout({
            reportId: input.reportId,
            targetVehicleId: input.targetVehicleId,
            entry: input.entry,
            alertLabel: input.alertLabel,
            digestLabel: input.digestLabel,
          })
        );
  if (!moved) throw new SharedBackendError("That unit is in another fleet.", 409);
  const report =
    mode === "postgres"
      ? await pgGetReport(orgId, input.reportId)
      : await localGetReport(input.reportId);
  if (!report) throw new SharedBackendError("Checkout report not found", 404);
  return report;
}

export async function checkoutSlackThread(
  orgId: string,
  reportId: string
): Promise<{ ts: string; channel?: string } | null> {
  const mode = assertConfigured();
  if (mode !== "postgres") return null;
  return pgCheckoutSlackThread(orgId, reportId);
}

export async function getPriorReports(
  orgId: string,
  vehicleId: string,
  currentId?: string,
  limit = 2,
  /** Reading on a check that is not stored yet. Ignored when `currentId` is set. */
  reading?: number
): Promise<CheckoutReport[]> {
  const mode = assertConfigured();
  const reports =
    mode === "postgres"
      ? await pgListVehicleReports(orgId, vehicleId)
      : (await localListReports()).filter(
          (report) => report.vehicleId === vehicleId && !report.archivedAt
        );
  if (!currentId) {
    if (reading == null || !Number.isFinite(reading)) return reports.slice(0, limit);
    return [...reports]
      .filter((report) => odometerNearEnough(reading, report.odometer))
      .sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt))
      .slice(0, limit);
  }
  const current =
    reports.find((report) => report.id === currentId) ?? (await getReport(orgId, currentId));
  if (!current) return reports.slice(0, limit);
  return earlierReports(
    reports.filter((report) => report.vehicleId === current.vehicleId),
    current,
    limit
  );
}

async function reportForIdempotencyKey(
  mode: "postgres" | "local-dev",
  orgId: string,
  key: string | undefined
): Promise<CheckoutReport | undefined> {
  if (!key) return undefined;
  return mode === "postgres"
    ? pgFindReportByIdempotency(orgId, key)
    : localFindReportByIdempotency(key);
}

export async function createReport(
  orgId: string,
  input: CheckoutReportInput,
  options?: {
    actor?: { role?: string | null; name?: string; userId?: string | null };
    /** Office tapped "Yes, this mileage is right". Ignored for a driver. */
    mileageConfirmed?: boolean;
    unitSticker?: { unit?: string; confidence?: number; angle?: string; overridden?: boolean; costUsd?: number };
  }
): Promise<CheckoutReport> {
  const mode = assertConfigured();
  if (input.idempotencyKey) {
    try {
      assertIdempotencyKey(input.idempotencyKey);
    } catch {
      throw new SharedBackendError("Idempotency key is invalid", 400);
    }
  }
  let replay = await reportForIdempotencyKey(mode, orgId, input.idempotencyKey);
  if (replay && input.idempotencyKey && input.signedAt && !replayIsSameCheck(replay, input)) {
    // Older phones reuse one key per driver and unit. This is a new check, not a
    // retry of the stored one, so it gets its own key instead of the old row.
    const followUp = followUpIdempotencyKey(input.idempotencyKey, input.signedAt);
    console.log(
      `[checkout-create] key=${input.idempotencyKey} result=new-check-old-key old=${replay.id} newKey=${followUp}`
    );
    input = { ...input, idempotencyKey: followUp };
    replay = await reportForIdempotencyKey(mode, orgId, followUp);
  }
  if (replay) {
    console.log(`[checkout-create] key=${input.idempotencyKey} result=replay report=${replay.id}`);
    return replay;
  }
  input = { ...input, odometer: odometerForStorage(input.odometer) };
  await assertFleet(mode, orgId, input.companyId);
  const now = new Date().toISOString();
  let vehicle =
    (await getVehicle(orgId, input.vehicleId)) ||
    (input.plate
      ? await findVehicleByPlate(orgId, input.companyId, input.plate)
      : undefined);
  if (signatureRequiredFor(input.type) && !input.signatureDataUrl?.trim()) {
    throw new SharedBackendError("Driver signature is required", 400);
  }
  if (isGenericDriverName(input.driverName)) {
    throw new SharedBackendError("Enter the signed-in driver's real name.", 400);
  }
  const powertrain = inferPowertrain(
    input.make,
    input.model,
    vehicle?.powertrain
  );
  const settingsDoc = await readStoredCompanySettings(orgId);
  const published = publicCompanySettings(settingsDoc);
  const inspection = isQuickReturn(input.type)
    ? (() => {
        const form = quickReturnInspectionForm({
          make: input.make,
          model: input.model,
          powertrain,
          fuelGauge: input.inspectionForm?.fuelGauge,
          notes: input.inspectionForm?.additionalComments,
          inspectedAt: input.inspectionForm?.inspectedAt,
        });
        const fuelError = quickReturnFuelError(form, powertrain);
        if (fuelError) throw new SharedBackendError(fuelError, 400);
        return { ok: true as const, form, missing: [] as never[] };
      })()
    : validateInspectionForm(input.inspectionForm, powertrain, {
        includeClover: usesClover(published, input.companyId),
        requireIssueReason: false,
      });
  if (!inspection.ok) {
    throw new SharedBackendError(inspection.error, 400);
  }
  if (vehicle && isVehicleArchived(vehicle)) {
    throw new SharedBackendError(VEHICLE_ARCHIVED_MESSAGE, 409);
  }
  if (!vehicle) {
    vehicle = await upsertVehicle(orgId, {
      companyId: input.companyId,
      unitNumber: input.unitNumber,
      plate: input.plate || input.unitNumber,
      make: input.make,
      model: input.model,
      year: input.year,
    });
  }
  const actor = {
    by: options?.actor?.name?.trim() || "Office",
    ...(options?.actor?.userId ? { byUserId: options.actor.userId } : {}),
    at: now,
  };
  let mileageOverride: CaptureNote["mileageOverride"];
  if (vehicle.lastMileage != null && readingIsImpossible(input.odometer, vehicle.lastMileage)) {
    if (!mileageOverrideAllowed(options?.actor?.role, options?.mileageConfirmed)) {
      const mates = await listVehicles(orgId, input.companyId);
      const verdict = assessMileage({
        entered: input.odometer,
        lastMileage: vehicle.lastMileage,
        vehicleId: vehicle.id,
        fleetId: vehicle.fleetId,
        units: mates,
      });
      if (verdict.blocked && verdict.message) {
        throw new SharedBackendError(verdict.message, 400);
      }
    } else {
      mileageOverride = actor;
    }
  }
  const seenUnit = unitKey(options?.unitSticker?.unit);
  const stickerConfidence = options?.unitSticker?.confidence;
  const expectedUnit = unitKey(input.unitNumber || vehicle.unitNumber);
  const captureNote: CaptureNote = {};
  if (seenUnit && typeof stickerConfidence === "number" && stickerConfidence >= 0 && stickerConfidence <= 1) {
    const cost = options?.unitSticker?.costUsd;
    captureNote.unitSticker = {
      unit: seenUnit,
      confidence: Math.round(stickerConfidence * 100) / 100,
      ...(options?.unitSticker?.angle ? { angle: options.unitSticker.angle.slice(0, 40) } : {}),
      at: now,
      ...(typeof cost === "number" && cost >= 0 && cost < 1 ? { costUsd: cost } : {}),
    };
    if (options?.unitSticker?.overridden && expectedUnit && seenUnit !== expectedUnit) {
      captureNote.unitOverride = actor;
    }
  }
  if (mileageOverride) captureNote.mileageOverride = mileageOverride;
  const plate = displayPlate(input.plate || vehicle.plate || input.unitNumber);
  const stamped = withAppResult({
    ...inspection.form,
    inspectedAt: inspection.form.inspectedAt || now,
    ...(captureNote.unitSticker || captureNote.unitOverride || captureNote.mileageOverride
      ? { captureNote }
      : {}),
  });
  const photoSteps = photoStepsForClient(
    { idempotencyKey: input.idempotencyKey, createdAt: now, type: input.type },
    photoStepsForCompany(published, input.companyId)
  );
  const report: CheckoutReport = {
    id: generateId(),
    ...input,
    vehicleId: vehicle.id,
    unitNumber: input.unitNumber || vehicle.unitNumber,
    plate,
    inspectionForm: stamped,
    photos: [],
    status: checkoutCompletionStatus(undefined, { photos: [], inspectionForm: stamped }, photoSteps),
    completedAt: input.completedAt || now,
    reviewStatus: reviewStatusForLight(
      stamped.trafficLight === "red" || stamped.trafficLight === "yellow"
        ? stamped.trafficLight
        : "green"
    ),
    flagged: inspectionFormFlagsReport(stamped),
    synced: true,
    createdAt: now,
    signatureDataUrl: input.signatureDataUrl,
    signedAt: input.signedAt,
    driverUserId: input.driverUserId,
    idempotencyKey: input.idempotencyKey,
  };
  let saved: CheckoutReport;
  try {
    saved =
      mode === "postgres" ? await pgPutReport(orgId, report) : await localPutReport(report);
  } catch (err) {
    const raced = await reportForIdempotencyKey(mode, orgId, input.idempotencyKey);
    if (raced && isUniqueViolation(err)) return raced;
    throw err;
  }
  if (saved.id !== report.id) return saved;
  // Damage alerts wait for the photos (see recordAlertsWhenReady).
  return saved;
}

function reportWithPhotos(
  existing: CheckoutReport,
  photos: VehiclePhoto[],
  steps: PhotoStep[]
): CheckoutReport {
  const form = existing.inspectionForm;
  const refresh = shouldRefreshAppResult(form, existing.reviewedBy);
  const stamped = form && refresh ? withAppResult(form, photos) : form;
  const light = stamped?.trafficLight;
  const reviewStatus =
    refresh && (light === "green" || light === "yellow" || light === "red")
      ? reviewStatusForLight(light)
      : existing.reviewStatus;
  return {
    ...existing,
    photos,
    inspectionForm: stamped,
    status: checkoutCompletionStatus(
      existing.status,
      { photos, inspectionForm: stamped || existing.inspectionForm },
      steps
    ),
    reviewStatus,
    flagged:
      reviewStatus === "conditional" ||
      reviewStatus === "fail" ||
      !!(existing.newDamageNotes && existing.newDamageNotes.trim()) ||
      reportHasPhotoDamage({ photos }) ||
      inspectionFormFlagsReport(stamped),
  };
}

/**
 * Store new photos and work out status from what the database now holds.
 * Postgres merges the photo list in one statement, so two uploads for the same
 * check at once cannot drop each other's photos.
 */
async function savePhotosToReport(
  mode: ReturnType<typeof assertConfigured>,
  orgId: string,
  existing: CheckoutReport,
  stored: VehiclePhoto[]
): Promise<CheckoutReport> {
  const steps = photoStepsForClient(
    existing,
    photoStepsForCompany(publicCompanySettings(await readStoredCompanySettings(orgId)), existing.companyId)
  );
  if (mode !== "postgres") {
    const photos = [...existing.photos];
    for (const photo of stored) {
      const idx = photos.findIndex((item) => item.angle === photo.angle);
      if (idx >= 0) photos[idx] = photo;
      else photos.push(photo);
    }
    return localPutReport(reportWithPhotos(existing, photos, steps));
  }
  if (!(await pgMergeReportPhotos(orgId, existing.id, stored))) {
    throw new SharedBackendError("Checkout report not found", 404);
  }
  const fresh = (await pgGetReport(orgId, existing.id)) ?? existing;
  const updated = reportWithPhotos(fresh, fresh.photos, steps);
  await pgUpdateReportPhotoResult(orgId, updated);
  return { ...updated, status: fresh.status === "complete" ? "complete" : updated.status, synced: true };
}

export async function addReportPhoto(
  orgId: string,
  reportId: string,
  angle: PhotoAngle,
  dataUrl: string,
  capturedAt?: string,
  flags?: {
    flaggedDamage?: boolean;
    damageNote?: string;
    qualityNote?: string;
    qualityOverride?: string;
    qualityOverrideReason?: string;
    knownDamageId?: string;
    knownDamageAnswer?: string;
    knownDamageAnsweredAt?: string;
    damageSpot?: unknown;
  }
): Promise<CheckoutReport> {
  const mode = assertConfigured();
  const existing =
    mode === "postgres" ? await pgGetReport(orgId, reportId) : await localGetReport(reportId);
  if (!existing) {
    throw new SharedBackendError("Checkout report not found", 404);
  }
  const url = await persistCheckoutPhoto(orgId, reportId, angle, dataUrl);
  const photo: VehiclePhoto = {
    angle,
    dataUrl: url,
    capturedAt: capturedAt || new Date().toISOString(),
    flaggedDamage: flags?.flaggedDamage || undefined,
    damageNote: cleanDamageNote(flags?.damageNote),
    qualityNote: cleanDamageNote(flags?.qualityNote),
    ...qualityOverrideFields(flags),
    ...knownDamageFields(flags),
    ...damageSpotFields(flags),
  };
  const saved = await savePhotosToReport(mode, orgId, existing, [photo]);
  if (flags?.flaggedDamage) {
    // Alerts go out when the last photo lands (confirmReportSent) or after 30 minutes.
  }
  return saved;
}

export async function addReportPhotos(
  orgId: string,
  reportId: string,
  incoming: Array<{
    angle: PhotoAngle;
    dataUrl: string;
    capturedAt?: string;
    flaggedDamage?: boolean;
    damageNote?: string;
    qualityNote?: string;
    qualityOverride?: string;
    qualityOverrideReason?: string;
    knownDamageId?: string;
    knownDamageAnswer?: string;
    knownDamageAnsweredAt?: string;
    damageSpot?: unknown;
  }>
): Promise<CheckoutReport> {
  const mode = assertConfigured();
  const existing =
    mode === "postgres" ? await pgGetReport(orgId, reportId) : await localGetReport(reportId);
  if (!existing) throw new SharedBackendError("Checkout report not found", 404);
  const stored = await Promise.all(
    incoming.map(async (item) => {
      const url = await persistCheckoutPhoto(orgId, reportId, item.angle, item.dataUrl);
      const photo: VehiclePhoto = {
        angle: item.angle,
        dataUrl: url,
        capturedAt: item.capturedAt || new Date().toISOString(),
        flaggedDamage: item.flaggedDamage || undefined,
        damageNote: cleanDamageNote(item.damageNote),
        qualityNote: cleanDamageNote(item.qualityNote),
        ...qualityOverrideFields(item),
        ...knownDamageFields(item),
        ...damageSpotFields(item),
      };
      return photo;
    })
  );
  const saved = await savePhotosToReport(mode, orgId, existing, stored);
  if (stored.some((photo) => photo.flaggedDamage)) {
    // Alerts go out when the last photo lands (confirmReportSent) or after 30 minutes.
  }
  return saved;
}

export async function patchReportPhotoFlags(
  orgId: string,
  reportId: string,
  angle: PhotoAngle,
  flags: { flaggedDamage: boolean; damageNote?: string }
): Promise<CheckoutReport> {
  const mode = assertConfigured();
  const existing =
    mode === "postgres" ? await pgGetReport(orgId, reportId) : await localGetReport(reportId);
  if (!existing) {
    throw new SharedBackendError("Checkout report not found", 404);
  }
  const photo = existing.photos.find((p) => p.angle === angle);
  if (!photo) {
    throw new SharedBackendError("Photo not found", 404);
  }
  const wasFlagged = Boolean(photo.flaggedDamage);
  const photos = existing.photos.map((p) =>
    p.angle === angle
      ? {
          ...p,
          flaggedDamage: flags.flaggedDamage || undefined,
          damageNote: resolveDamageNote(
            flags.flaggedDamage,
            flags.damageNote,
            p.damageNote
          ),
        }
      : p
  );
  const steps = photoStepsForClient(
    existing,
    photoStepsForCompany(publicCompanySettings(await readStoredCompanySettings(orgId)), existing.companyId)
  );
  const updated = reportWithPhotos(existing, photos, steps);
  const saved = mode === "postgres" ? await pgPutReport(orgId, updated) : await localPutReport(updated);
  if (flags.flaggedDamage && !wasFlagged) {
    void recordAlertsWhenReady(orgId, saved, "photo-flags");
  }
  return saved;
}

/** Office review mark on one photo (driver tally). Leaves the photo and its flags alone. */
export async function setPhotoDamageReview(
  orgId: string,
  reportId: string,
  angle: PhotoAngle,
  review: { kind: "false_report" | "missed_damage"; by: string; at: string }
): Promise<CheckoutReport> {
  const mode = assertConfigured();
  const existing =
    mode === "postgres" ? await pgGetReport(orgId, reportId) : await localGetReport(reportId);
  if (!existing) throw new SharedBackendError("Checkout report not found", 404);
  if (!existing.photos.some((p) => p.angle === angle)) {
    throw new SharedBackendError("Photo not found", 404);
  }
  const photos = existing.photos.map((p) => (p.angle === angle ? { ...p, damageReview: review } : p));
  const updated = { ...existing, photos };
  return mode === "postgres" ? pgPutReport(orgId, updated) : localPutReport(updated);
}

/** Save bot photo check results (and office decisions) on the report's photos. */
export async function setPhotoChecks(
  orgId: string,
  reportId: string,
  update: (photo: VehiclePhoto) => VehiclePhoto
): Promise<CheckoutReport> {
  const mode = assertConfigured();
  const existing =
    mode === "postgres" ? await pgGetReport(orgId, reportId) : await localGetReport(reportId);
  if (!existing) throw new SharedBackendError("Checkout report not found", 404);
  const updated = { ...existing, photos: existing.photos.map(update) };
  return mode === "postgres" ? pgPutReport(orgId, updated) : localPutReport(updated);
}

export async function setReportArchived(
  orgId: string,
  id: string,
  archived: boolean
): Promise<CheckoutReport> {
  const mode = assertConfigured();
  const report =
    mode === "postgres"
      ? await pgSetReportArchived(orgId, id, archived)
      : await localSetReportArchived(id, archived);
  if (!report) throw new SharedBackendError("Checkout report not found", 404);
  return report;
}

export async function deleteReport(orgId: string, id: string): Promise<void> {
  const mode = assertConfigured();
  const existing = mode === "postgres" ? await pgGetReport(orgId, id) : await localGetReport(id);
  if (!existing) throw new SharedBackendError("Checkout report not found", 404);
  await Promise.all(existing.photos.map((photo) => deleteStoredPhoto(photo.dataUrl)));
  const removed = mode === "postgres" ? await pgDeleteReport(orgId, id) : await localDeleteReport(id);
  if (!removed) throw new SharedBackendError("Checkout report not found", 404);
}

const USER_ROLES = ["super_admin", "management", "tech", "driver"] as const;

export async function listAppUsers(orgId: string): Promise<SharedAppUser[]> {
  const mode = assertConfigured();
  return mode === "postgres" ? pgListUsers(orgId) : localListUsers();
}

export async function createAppUser(orgId: string, input: {
  name: string;
  email: string;
  role: SharedAppUser["role"];
}): Promise<SharedAppUser> {
  const mode = assertConfigured();
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  if (!name || !email) throw new SharedBackendError("Name and email are required", 400);
  if (!USER_ROLES.includes(input.role)) throw new SharedBackendError("Choose a role", 400);
  const existing = await listAppUsers(orgId);
  if (existing.some((user) => user.email.toLowerCase() === email)) {
    throw new SharedBackendError("A user with that email already exists", 409);
  }
  const user: SharedAppUser = {
    id: generateId(),
    name,
    email,
    role: input.role,
    active: true,
    createdAt: new Date().toISOString(),
  };
  return mode === "postgres" ? pgInsertUser(orgId, user) : localInsertUser(user);
}

export async function updateAppUser(
  orgId: string,
  id: string,
  patch: Partial<Pick<SharedAppUser, "name" | "email" | "role" | "active">>
): Promise<SharedAppUser> {
  const mode = assertConfigured();
  if (patch.role && !USER_ROLES.includes(patch.role)) {
    throw new SharedBackendError("Choose a role", 400);
  }
  const user = mode === "postgres" ? await pgUpdateUser(orgId, id, patch) : await localUpdateUser(id, patch);
  if (!user) throw new SharedBackendError("User not found", 404);
  return user;
}

export async function listOfficeAlerts(
  orgId: string,
  includeArchived = false
): Promise<SharedOfficeAlert[]> {
  const mode = assertConfigured();
  return mode === "postgres"
    ? pgListAlerts(orgId, includeArchived)
    : localListAlerts(includeArchived);
}

/** Org-wide read state: once anyone in the office marks it read, it is read for everyone. */
export async function setOfficeAlertsRead(
  orgId: string,
  ids: string[],
  read: boolean,
  readBy: string | null
): Promise<SharedOfficeAlert[]> {
  const mode = assertConfigured();
  if (!ids.length) return [];
  return mode === "postgres"
    ? pgSetAlertsRead(orgId, ids, read, readBy)
    : localSetAlertsRead(ids, read, readBy);
}

/** Every open check of one unit, newest first (before/after photos). */
export async function listVehicleReports(
  orgId: string,
  vehicleId: string
): Promise<CheckoutReport[]> {
  const mode = assertConfigured();
  return mode === "postgres"
    ? pgListVehicleReports(orgId, vehicleId)
    : (await localListReports()).filter(
        (report) => report.vehicleId === vehicleId && !report.archivedAt
      );
}

export async function setOfficeAlertArchived(
  orgId: string,
  id: string,
  archived: boolean
): Promise<SharedOfficeAlert> {
  const mode = assertConfigured();
  const alert =
    mode === "postgres"
      ? await pgSetAlertArchived(orgId, id, archived)
      : await localSetAlertArchived(id, archived);
  if (!alert) throw new SharedBackendError("Alert not found", 404);
  return alert;
}

export async function deleteOfficeAlert(orgId: string, id: string): Promise<void> {
  const mode = assertConfigured();
  const removed = mode === "postgres" ? await pgDeleteAlert(orgId, id) : await localDeleteAlert(id);
  if (!removed) throw new SharedBackendError("Alert not found", 404);
}

export async function reviewReport(
  orgId: string,
  reportId: string,
  input: CheckoutReviewInput
): Promise<CheckoutReport> {
  const mode = assertConfigured();
  const existing =
    mode === "postgres" ? await pgGetReport(orgId, reportId) : await localGetReport(reportId);
  if (!existing) {
    throw new SharedBackendError("Checkout report not found", 404);
  }
  const officeLight =
    input.reviewStatus === "pass"
      ? "green"
      : input.reviewStatus === "conditional"
        ? "yellow"
        : input.reviewStatus === "fail"
          ? "red"
          : existing.inspectionForm?.trafficLight;
  const updated: CheckoutReport = {
    ...existing,
    inspectionForm: existing.inspectionForm
      ? {
          ...existing.inspectionForm,
          trafficLight: officeLight,
          resultSource: "office",
        }
      : existing.inspectionForm,
    reviewStatus: input.reviewStatus,
    reviewNotes: input.reviewNotes,
    newDamageNotes: input.newDamageNotes,
    retakeAngles:
      input.reviewStatus === "conditional" ? input.retakeAngles : undefined,
    reviewedAt: new Date().toISOString(),
    reviewedBy: input.reviewedBy,
    flagged:
      input.reviewStatus === "conditional" ||
      input.reviewStatus === "fail" ||
      !!(input.newDamageNotes && input.newDamageNotes.trim()) ||
      reportHasPhotoDamage(existing) ||
      inspectionFormFlagsReport(existing.inspectionForm),
  };
  if (mode === "postgres") return pgPutReport(orgId, updated);
  const saved = await localPatchReport(reportId, updated);
  if (!saved) throw new SharedBackendError("Checkout report not found", 404);
  return saved;
}

export function backendStatus() {
  return {
    mode: sharedBackendMode(),
    production: process.env.NODE_ENV === "production" || process.env.VERCEL === "1",
  };
}

async function readStoredCompanySettings(orgId: string) {
  const mode = assertConfigured();
  const raw =
    mode === "postgres"
      ? await pgReadCompanySettings(orgId)
      : await localReadCompanySettings();
  return parseCompanySettings(raw);
}

export async function getPublicCompanySettings(orgId: string): Promise<PublicCompanySettings> {
  return publicCompanySettings(await readStoredCompanySettings(orgId));
}

export async function saveCompanySettings(
  orgId: string,
  patch: CompanySettingsPatch
): Promise<PublicCompanySettings> {
  const mode = assertConfigured();
  const current = await readStoredCompanySettings(orgId);
  const next = mergeCompanySettings(current, patch);
  const json = next ? JSON.stringify(next) : null;
  if (mode === "postgres") await pgWriteCompanySettings(orgId, json);
  else await localWriteCompanySettings(next);
  return publicCompanySettings(next);
}

export async function getFleetSettings(orgId: string): Promise<FleetSettings> {
  const mode = assertConfigured();
  return mode === "postgres" ? pgGetFleetSettings(orgId) : localGetFleetSettings();
}

export async function updateFleetSettings(
  orgId: string,
  patch: Partial<FleetSettings>
): Promise<FleetSettings> {
  const mode = assertConfigured();
  const next =
    mode === "postgres"
      ? await pgSetFleetSettings(orgId, patch)
      : await localSetFleetSettings(patch);
  return next;
}

/** Read-only office view of stuck checks (any age) and checks sent without photos (last 14 days). */
export async function listStuckChecks(orgId: string, now = Date.now()) {
  const mode = assertConfigured();
  const since = new Date(now - STUCK_LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const published = publicCompanySettings(await readStoredCompanySettings(orgId));
  const stepsFor = (companyId: string) => photoStepsForCompany(published, companyId);
  if (mode === "postgres") {
    const [unsent, recent] = await Promise.all([
      pgListUnsentReportsForStuck(orgId),
      pgListRecentReportsForStuck(orgId, since),
    ]);
    return {
      stuck: classifyStuckChecks(unsent, stepsFor, now).stuck,
      sentWithoutPhotos: classifyStuckChecks(recent, stepsFor, now).sentWithoutPhotos,
    };
  }
  const sets = stuckPageReportSets(await localListReports(), now);
  return {
    stuck: classifyStuckChecks(sets.forStuck, stepsFor, now).stuck,
    sentWithoutPhotos: classifyStuckChecks(sets.forSentWithoutPhotos, stepsFor, now).sentWithoutPhotos,
  };
}

export async function listLatestReportsByVehicle(orgId: string): Promise<Map<string, LatestUnitReport>> {
  const mode = assertConfigured();
  if (mode === "postgres") {
    const rows = await pgListLatestUnarchivedReportsByVehicle(orgId);
    return latestReportsByVehicle(rows);
  }
  return latestReportsByVehicle(await localListReports());
}

export async function vehiclesWithCurrentlyOut<T extends {
  id: string;
  billingCheckedOutBy?: string;
  billingLastCheckedAt?: string;
}>(orgId: string, vehicles: T[]): Promise<T[]> {
  const latest = await listLatestReportsByVehicle(orgId);
  return applyCurrentlyOutToVehicles(vehicles, latest);
}
