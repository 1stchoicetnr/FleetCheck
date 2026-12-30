import type { VehicleOutOfService } from "./out-of-service";
import type { StuckCheckRow, StuckUploadSummary } from "./stuck-checks";
import type { CheckoutInspectionForm, Powertrain } from "./inspection-form";
import {
  AlertEventType,
  CheckoutReport,
  CheckoutReviewStatus,
  CheckoutType,
  Company,
  PhotoAngle,
  VehicleKnownIssue,
} from "./types";
import type { FleetSettings } from "./fleet-settings";
import type { RankedMoveUnit } from "./move-check";
import type { DriverCorrectionPatch } from "./checkout-driver-fix";

export interface SharedFleet {
  id: string;
  name: string;
  type: string;
  companyId: string;
  archivedAt?: string;
  createdAt: string;
}

export interface SharedVehicle {
  id: string;
  companyId: string;
  fleetId?: string;
  unitNumber: string;
  plate: string;
  make: string;
  model: string;
  year: number;
  lastMileage?: number;
  archivedAt?: string;
  powertrain?: Powertrain;
  lastOilChangeMileage?: number;
  knownIssue?: VehicleKnownIssue;
  outOfService?: VehicleOutOfService;
  billingServiceStatus?: "active" | "backup" | "maintenance_needed" | "out_of_service";
  billingStatusReason?: string;
  billingTaxPool?: "tax_paid_company" | "reseller_lease";
  billingLastOdometer?: number;
  billingCheckedOutBy?: string;
  billingLastCheckedAt?: string;
  currentlyOut?: boolean;
  checkedOutBy?: string;
  checkedOutAt?: string;
  createdAt: string;
}

function officePinHeader(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const pin = sessionStorage.getItem("fleetcheck-office-pin") || "";
  return pin ? { "x-office-pin": pin } : {};
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** Server functions stop at 60 seconds. A phone on a dead signal must not wait forever. */
export const API_TIMEOUT_MS = 30_000;
export const UPLOAD_TIMEOUT_MS = 75_000;

export function requestTimeoutMs(path: string, method?: string): number {
  if ((method || "GET").toUpperCase() !== "POST") return API_TIMEOUT_MS;
  return path.startsWith("/api/checkout-reports") ? UPLOAD_TIMEOUT_MS : API_TIMEOUT_MS;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), requestTimeoutMs(path, init?.method))
    : null;
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...officePinHeader(),
        ...(init?.headers || {}),
      },
    });
  } catch (err) {
    if (controller?.signal.aborted) {
      // No status: the outbox treats this as a signal problem and tries again.
      throw new Error("The upload timed out. It is still on this phone and will try again.");
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status);
  }
  return data;
}

export async function fetchSharedStatus() {
  return api<{ mode: string; production: boolean }>("/api/shared-health");
}

// Company list rarely changes; reuse it briefly so every screen change
// does not refetch it. Concurrent callers share one request.
const COMPANIES_TTL_MS = 60_000;
let companiesCache: { at: number; value: Promise<Company[]> } | null = null;

export async function fetchCompanies(): Promise<Company[]> {
  if (companiesCache && Date.now() - companiesCache.at < COMPANIES_TTL_MS) {
    return companiesCache.value;
  }
  const value = api<{ companies: Company[] }>("/api/companies").then(
    (data) => data.companies
  );
  companiesCache = { at: Date.now(), value };
  value.catch(() => {
    if (companiesCache?.value === value) companiesCache = null;
  });
  return value;
}

export async function fetchFleets(options?: {
  includeArchived?: boolean;
}): Promise<SharedFleet[]> {
  const params = new URLSearchParams();
  if (options?.includeArchived) params.set("includeArchived", "1");
  const qs = params.toString();
  const data = await api<{ fleets: SharedFleet[] }>(`/api/fleets${qs ? `?${qs}` : ""}`);
  return data.fleets;
}

export async function createFleet(input: {
  name: string;
  type: string;
  companyId: string;
}): Promise<SharedFleet> {
  const data = await api<{ fleet: SharedFleet }>("/api/fleets", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.fleet;
}

export async function updateFleet(
  id: string,
  patch: { name?: string; archived?: boolean }
): Promise<SharedFleet> {
  const data = await api<{ fleet: SharedFleet }>(`/api/fleets/${id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return data.fleet;
}

export async function deleteFleet(id: string): Promise<void> {
  await api(`/api/fleets/${id}`, { method: "DELETE" });
}

export async function fetchVehicles(
  companyId?: string,
  options?: { includeArchived?: boolean }
): Promise<SharedVehicle[]> {
  const params = new URLSearchParams();
  if (companyId) params.set("companyId", companyId);
  if (options?.includeArchived) params.set("includeArchived", "1");
  const qs = params.toString();
  const data = await api<{ vehicles: SharedVehicle[]; hourly_recommended_units?: string[] }>(
    `/api/vehicles${qs ? `?${qs}` : ""}`
  );
  lastHourlyRecommendedUnits = data.hourly_recommended_units ?? [];
  return data.vehicles;
}

let lastHourlyRecommendedUnits: string[] = [];

export function cachedHourlyRecommendedUnits(): string[] {
  return lastHourlyRecommendedUnits;
}

export async function fetchBillingHandoffState() {
  return api<{
    handoff: {
      driverId?: string;
      driverName?: string;
      driverType?: "lease" | "hourly";
      action?: "checkout" | "checkin" | "switch";
      unit?: string;
      returnUrl?: string;
      switchStep?: 1 | 2;
    } | null;
    driverType: "lease" | "hourly" | null;
    drivers: Array<{ id: string; name: string; driver_type: "lease" | "hourly" }>;
    hourly_recommended_units: string[];
  }>("/api/billing-handoff/state");
}

export async function retryBillingSync(reportId?: string) {
  return api<{
    inserted: number;
    updated: number;
    skipped: number;
    unmatched_drivers: string[];
    errors: string[];
  }>("/api/billing-sync/retry", {
    method: "POST",
    body: JSON.stringify(reportId ? { reportId } : {}),
  });
}

export async function setVehicleArchived(
  id: string,
  archived: boolean,
  officePin: string
): Promise<SharedVehicle> {
  const data = await api<{ vehicle: SharedVehicle }>(`/api/vehicles/${id}`, {
    method: "PATCH",
    headers: { "x-office-pin": officePin },
    body: JSON.stringify({ archived }),
  });
  return data.vehicle;
}

/** Office may set Out of Service; only Manager/Owner may set it back to Ready. */
export async function setVehicleOutOfService(
  id: string,
  outOfService: boolean,
  reason?: string
): Promise<SharedVehicle> {
  const data = await api<{ vehicle: SharedVehicle }>(`/api/vehicles/${id}`, {
    method: "PATCH",
    headers: officePinHeader(),
    body: JSON.stringify(outOfService ? { outOfService, reason } : { outOfService }),
  });
  return data.vehicle;
}

export async function setVehiclePowertrain(
  id: string,
  powertrain: Powertrain,
  officePin: string
): Promise<SharedVehicle> {
  const data = await api<{ vehicle: SharedVehicle }>(`/api/vehicles/${id}`, {
    method: "PATCH",
    headers: { "x-office-pin": officePin },
    body: JSON.stringify({ powertrain }),
  });
  return data.vehicle;
}

export async function upsertSharedVehicle(input: {
  companyId: string;
  fleetId?: string;
  unitNumber?: string;
  plate: string;
  make: string;
  model: string;
  year: number;
  powertrain?: Powertrain;
}): Promise<SharedVehicle> {
  const data = await api<{ vehicle: SharedVehicle }>("/api/vehicles", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.vehicle;
}

export async function fetchCheckoutReports(options?: {
  includeArchived?: boolean;
  companyId?: string;
  vehicleId?: string;
  status?: string;
  limit?: number;
  offset?: number;
}): Promise<{
  reports: CheckoutReport[];
  total: number;
  flagged: number;
  stuck?: number;
  stuckChecks?: StuckUploadSummary[];
  limit: number;
  offset: number;
}> {
  const params = new URLSearchParams();
  if (options?.includeArchived) params.set("includeArchived", "1");
  if (options?.companyId) params.set("companyId", options.companyId);
  if (options?.vehicleId) params.set("vehicleId", options.vehicleId);
  if (options?.status) params.set("status", options.status);
  if (options?.limit != null) params.set("limit", String(options.limit));
  if (options?.offset != null) params.set("offset", String(options.offset));
  const qs = params.toString();
  return api(`/api/checkout-reports${qs ? `?${qs}` : ""}`);
}

export async function updateSharedVehicleService(
  id: string,
  patch: {
    knownIssue?: VehicleKnownIssue | null;
    lastOilChangeMileage?: number | null;
  }
): Promise<SharedVehicle> {
  const data = await api<{ vehicle: SharedVehicle }>(`/api/vehicles/${id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return data.vehicle;
}

export async function fetchMoveCheckOptions(reportId: string): Promise<{
  units: RankedMoveUnit[];
  hasSlackThread: boolean;
}> {
  return api(`/api/checkout-reports/${encodeURIComponent(reportId)}/move`);
}

export async function moveCheckoutToUnit(
  reportId: string,
  input: { vehicleId: string; note?: string; notifySlack?: boolean }
): Promise<{ report: CheckoutReport; slack: "skipped" | "sent" | "no_thread" | "failed" }> {
  return api(`/api/checkout-reports/${encodeURIComponent(reportId)}/move`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function setCheckoutReportArchived(
  id: string,
  archived: boolean
): Promise<CheckoutReport> {
  const data = await api<{ report: CheckoutReport }>(`/api/checkout-reports/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ archived }),
  });
  return data.report;
}

export async function deleteCheckoutReport(id: string): Promise<void> {
  await api(`/api/checkout-reports/${id}`, { method: "DELETE" });
}

export interface OfficeAlert {
  id: string;
  type: AlertEventType;
  message: string;
  vehicleId: string;
  vehiclePlate: string;
  actorName: string;
  reportId?: string;
  createdAt: string;
  read: boolean;
  readAt?: string;
  readBy?: string;
  archivedAt?: string;
  /** Damage details read from the linked check. */
  details?: {
    issueFlags: string[];
    photos: { angle: string; label: string; note?: string; src?: string }[];
    notes: string[];
    marks: string[];
    /** Before / after photos for each damaged slot. */
    compare?: import("./damage-before-after").BeforeAfterPair[];
    /** Found by, last clean check, and every check in between. */
    whoHadIt?: import("./repair-report").WhoHadItLast;
    /** Bot photo check findings (office queue only until confirmed). */
    photoCheck?: PhotoCheckFinding[];
  };
}

export interface PhotoCheckFinding {
  angle: string;
  label: string;
  summary: string;
  confidence: number;
  box?: import("./photo-check").ChangeBox;
  againstKind: "clean" | "known";
  review?: { verdict: "confirmed" | "dismissed" | "already_known"; by: string; at: string };
  knownDamageAnswer?: "same" | "new";
  after: { src: string; completedAt: string; driverName: string };
  before?: { src: string; completedAt: string; driverName: string };
}

export async function reviewPhotoCheck(
  reportId: string,
  angle: string,
  verdict: "confirm" | "dismiss" | "already_known"
): Promise<{ ok: boolean; verdict?: string; alert?: string }> {
  return api(`/api/checkout-reports/${reportId}/photo-check`, {
    method: "POST",
    headers: officePinHeader(),
    body: JSON.stringify({ angle, verdict }),
  });
}

export interface PhotoCheckStatus {
  settings: import("./photo-check").PhotoCheckSettings;
  spend: number;
  calls: number;
  gatewayConfigured: boolean;
  model: string;
}

export async function fetchPhotoCheckStatus(): Promise<PhotoCheckStatus> {
  return api<PhotoCheckStatus>("/api/photo-check/status", { headers: officePinHeader() });
}

export async function fetchOfficeAlerts(options?: {
  includeArchived?: boolean;
}): Promise<OfficeAlert[]> {
  const query = options?.includeArchived ? "?includeArchived=1" : "";
  const data = await api<{ alerts: OfficeAlert[] }>(`/api/alerts${query}`);
  return data.alerts;
}

export async function setOfficeAlertArchived(
  id: string,
  archived: boolean
): Promise<OfficeAlert> {
  const data = await api<{ alert: OfficeAlert }>(`/api/alerts/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ archived }),
  });
  return data.alert;
}

/** Org-wide: read for everyone in the office. */
export async function setOfficeAlertRead(id: string, read = true): Promise<OfficeAlert> {
  const data = await api<{ alert: OfficeAlert }>(`/api/alerts/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ read }),
  });
  return data.alert;
}

/** Marks every open alert in your fleets read, for everyone. */
export async function markAllOfficeAlertsRead(): Promise<number> {
  const data = await api<{ count: number }>("/api/alerts/read-all", {
    method: "POST",
    body: JSON.stringify({}),
  });
  return data.count;
}

export async function deleteOfficeAlert(id: string): Promise<void> {
  await api(`/api/alerts/${id}`, { method: "DELETE" });
}

export async function fetchCompanySettings(): Promise<import("./company-settings").PublicCompanySettings> {
  const data = await api<{ settings: import("./company-settings").PublicCompanySettings }>(
    "/api/company-settings"
  );
  return data.settings;
}

export async function saveCompanySettings(
  patch: import("./company-settings").CompanySettingsPatch
): Promise<import("./company-settings").PublicCompanySettings> {
  const data = await api<{ settings: import("./company-settings").PublicCompanySettings }>(
    "/api/company-settings",
    { method: "PATCH", body: JSON.stringify(patch) }
  );
  return data.settings;
}

export async function fetchMyChecks(): Promise<CheckoutReport[]> {
  const data = await api<{ reports: CheckoutReport[] }>("/api/my-checks");
  return data.reports;
}

export async function markCheckoutSent(
  reportId: string,
  options?: { withoutPhotos?: boolean }
): Promise<CheckoutReport> {
  const data = await api<{ report: CheckoutReport }>(
    `/api/checkout-reports/${reportId}/sent`,
    {
      method: "POST",
      body: JSON.stringify(options?.withoutPhotos ? { withoutPhotos: true } : {}),
    }
  );
  return data.report;
}

export async function fetchCheckoutReport(
  id: string
): Promise<CheckoutReport | null> {
  const data = await api<{ report: CheckoutReport | null }>(
    `/api/checkout-reports/${id}`
  );
  return data.report;
}

/** Driver read of their own check, including one Office archived. */
export async function fetchDriverCheckoutReport(
  id: string
): Promise<CheckoutReport | null> {
  const data = await api<{ report: CheckoutReport | null }>(
    `/api/checkout-reports/${id}/driver`
  );
  return data.report;
}

export async function correctDriverCheckoutReport(
  id: string,
  patch: DriverCorrectionPatch
): Promise<CheckoutReport> {
  const data = await api<{ report: CheckoutReport }>(
    `/api/checkout-reports/${id}/driver`,
    { method: "PATCH", body: JSON.stringify(patch) }
  );
  return data.report;
}

export async function discardDriverCheckoutReport(id: string): Promise<CheckoutReport> {
  const data = await api<{ report: CheckoutReport }>(
    `/api/checkout-reports/${id}/discard`,
    { method: "POST", body: JSON.stringify({}) }
  );
  return data.report;
}

export async function fetchPriorReports(
  vehicleId: string,
  currentId?: string,
  limit?: number,
  odometer?: number
): Promise<CheckoutReport[]> {
  const params = new URLSearchParams({ vehicleId });
  if (currentId) params.set("currentId", currentId);
  if (limit) params.set("limit", String(limit));
  if (odometer != null && Number.isFinite(odometer)) params.set("odometer", String(odometer));
  const data = await api<{ reports: CheckoutReport[] }>(
    `/api/checkout-reports/priors?${params.toString()}`
  );
  return data.reports;
}

export async function createCheckoutReport(input: {
  companyId: string;
  vehicleId: string;
  unitNumber: string;
  plate?: string;
  year: number;
  make: string;
  model: string;
  odometer: number;
  driverName: string;
  dispatcherName: string;
  type: CheckoutType;
  inspectionForm?: CheckoutInspectionForm;
  signatureDataUrl?: string;
  signedAt?: string;
  idempotencyKey?: string;
  originalDriverUserId?: string;
  originalDriverName?: string;
  capturedAt?: string;
  mileageConfirmed?: boolean;
  unitSticker?: { unit: string; confidence: number; angle?: string; overridden?: boolean; costUsd?: number };
}): Promise<CheckoutReport> {
  const data = await api<{ report: CheckoutReport }>("/api/checkout-reports", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.report;
}

/** Read the painted unit number. A skip or a failure must not block the walkaround. */
export async function readUnitStickerPhoto(
  dataUrl: string
): Promise<
  { skipped: "off" | "cap" | "unavailable" | "failed" } | { unit: string; confidence: number; costUsd?: number }
> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 14_000) : null;
  try {
    const res = await fetch("/api/unit-sticker", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dataUrl }),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) return { skipped: "failed" };
    const data = (await res.json()) as { skipped?: string; unit?: string; confidence?: number; costUsd?: number };
    if (data.skipped === "off" || data.skipped === "cap" || data.skipped === "unavailable" || data.skipped === "failed") {
      return { skipped: data.skipped };
    }
    return {
      unit: typeof data.unit === "string" ? data.unit : "",
      confidence: typeof data.confidence === "number" ? data.confidence : 0,
      ...(typeof data.costUsd === "number" ? { costUsd: data.costUsd } : {}),
    };
  } catch {
    return { skipped: "failed" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function uploadCheckoutPhotos(
  reportId: string,
  photos: Array<{
    angle: PhotoAngle;
    dataUrl: string;
    capturedAt?: string;
    flaggedDamage?: boolean;
    damageNote?: string;
    qualityNote?: string;
    qualityOverride?: string;
    qualityOverrideReason?: string;
  }>
): Promise<CheckoutReport> {
  const data = await api<{ report: CheckoutReport }>(
    `/api/checkout-reports/${reportId}/photos`,
    {
      method: "POST",
      body: JSON.stringify({ photos }),
    }
  );
  return data.report;
}

export async function uploadCheckoutPhoto(
  reportId: string,
  angle: PhotoAngle,
  dataUrl: string,
  capturedAt?: string,
  flags?: { flaggedDamage?: boolean; damageNote?: string }
): Promise<CheckoutReport> {
  const data = await api<{ report: CheckoutReport }>(
    `/api/checkout-reports/${reportId}/photos`,
    {
      method: "POST",
      body: JSON.stringify({
        angle,
        dataUrl,
        capturedAt,
        flaggedDamage: flags?.flaggedDamage,
        damageNote: flags?.damageNote,
      }),
    }
  );
  return data.report;
}

export async function flagCheckoutPhoto(
  reportId: string,
  angle: PhotoAngle,
  flaggedDamage: boolean,
  officePin: string,
  damageNote?: string
): Promise<CheckoutReport> {
  const data = await api<{ report: CheckoutReport }>(
    `/api/checkout-reports/${reportId}/photos/${angle}`,
    {
      method: "PATCH",
      headers: { "x-office-pin": officePin },
      body: JSON.stringify({ flaggedDamage, damageNote }),
    }
  );
  return data.report;
}

export async function resendCheckoutToSlack(
  reportId: string
): Promise<"sent" | "already_sent" | "failed" | "dead" | "skipped"> {
  const data = await api<{ status: "sent" | "already_sent" | "failed" | "dead" | "skipped" }>(
    `/api/checkout-reports/${reportId}/slack`,
    { method: "POST" }
  );
  return data.status;
}

export async function reviewCheckoutReport(
  reportId: string,
  input: {
    reviewStatus: CheckoutReviewStatus;
    reviewNotes?: string;
    newDamageNotes?: string;
    retakeAngles?: PhotoAngle[];
    reviewedBy: string;
  },
  officePin: string
): Promise<CheckoutReport> {
  const data = await api<{ report: CheckoutReport }>(
    `/api/checkout-reports/${reportId}`,
    {
      method: "PATCH",
      headers: { "x-office-pin": officePin },
      body: JSON.stringify(input),
    }
  );
  return data.report;
}

export async function verifyOfficePinRemote(
  pin: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await api("/api/office-pin", {
      method: "POST",
      body: JSON.stringify({ pin }),
    });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Incorrect PIN. Try again.",
    };
  }
}

export interface AppUserRecord {
  id: string;
  name: string;
  email: string;
  role: "super_admin" | "management" | "tech" | "driver";
  active: boolean;
  createdAt: string;
}

export async function fetchAppFeedback(): Promise<
  import("@/lib/feedback").StoredFeedback[]
> {
  const data = await api<{ feedback?: import("@/lib/feedback").StoredFeedback[] }>(
    "/api/feedback"
  );
  return data.feedback ?? [];
}

export async function fetchAppUsers(): Promise<AppUserRecord[]> {
  const data = await api<{ users: AppUserRecord[] }>("/api/users");
  return data.users;
}

export async function createAppUser(input: {
  name: string;
  email: string;
  role: AppUserRecord["role"];
}): Promise<AppUserRecord> {
  const data = await api<{ user: AppUserRecord }>("/api/users", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.user;
}

export async function updateAppUser(
  id: string,
  patch: Partial<Pick<AppUserRecord, "name" | "email" | "role" | "active">>
): Promise<AppUserRecord> {
  const data = await api<{ user: AppUserRecord }>(`/api/users/${id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return data.user;
}

export async function fetchFleetSettings(): Promise<FleetSettings> {
  const data = await api<{ settings: FleetSettings }>("/api/fleet-settings");
  return data.settings;
}

export async function updateFleetSettings(input: {
  allowDriverAddVehicles: boolean;
}): Promise<FleetSettings> {
  const data = await api<{ settings: FleetSettings }>("/api/fleet-settings", {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  return data.settings;
}

export async function fetchStuckChecks(): Promise<{
  stuck: StuckCheckRow[];
  sentWithoutPhotos: StuckCheckRow[];
}> {
  return api("/api/checkout-reports/stuck");
}

// --- Known damage -------------------------------------------------------------

export type KnownDamageItem = import("./known-damage").KnownDamage;

export async function fetchKnownDamage(vehicleId: string): Promise<KnownDamageItem[]> {
  const data = await api<{ items: KnownDamageItem[] }>(
    `/api/vehicles/${encodeURIComponent(vehicleId)}/known-damage`
  );
  return data.items;
}

export async function addKnownDamage(
  vehicleId: string,
  input: import("./known-damage").KnownDamageInput
): Promise<KnownDamageItem> {
  const data = await api<{ item: KnownDamageItem }>(
    `/api/vehicles/${encodeURIComponent(vehicleId)}/known-damage`,
    { method: "POST", body: JSON.stringify(input) }
  );
  return data.item;
}

export async function updateKnownDamage(
  vehicleId: string,
  id: string,
  patch: import("./known-damage").KnownDamagePatch
): Promise<KnownDamageItem> {
  const data = await api<{ item: KnownDamageItem }>(
    `/api/vehicles/${encodeURIComponent(vehicleId)}/known-damage/${encodeURIComponent(id)}`,
    { method: "PATCH", body: JSON.stringify(patch) }
  );
  return data.item;
}

export async function fetchKnownDamageSummary(): Promise<{
  units: Array<{ vehicleId: string; unitNumber: string; plate: string; items: KnownDamageItem[] }>;
  fixLater: number;
  overdue: number;
  today: string;
}> {
  return api("/api/known-damage");
}

export async function reviewDamageAnswer(
  reportId: string,
  angle: string,
  verdict: "not_new" | "actually_new"
): Promise<{ kind: string; alert: string }> {
  return api(`/api/checkout-reports/${encodeURIComponent(reportId)}/damage-review`, {
    method: "POST",
    body: JSON.stringify({ angle, verdict }),
  });
}

export type SpotCheckItem = {
  key: string;
  reportId: string;
  vehicleId: string;
  unitNumber: string;
  plate: string;
  driverName: string;
  completedAt: string;
  angle: string;
  reviewKind?: string;
  known: KnownDamageItem | null;
  photoSrc: string;
};

export async function fetchSpotCheck(): Promise<{ items: SpotCheckItem[]; week: string; total: number }> {
  return api("/api/known-damage/spot-check");
}
