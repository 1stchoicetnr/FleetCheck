import { missingCheckoutFieldLabels, missingCheckoutFieldsError } from "./checkout-missing";
import { parseOdometerInput } from "./odometer-input";
import { dispatcherRequiredFor } from "./quick-return";

/** Shown when the driver tries to continue without a dispatcher. */
export const DISPATCHER_REQUIRED_MESSAGE =
  "Enter the dispatcher. If you don't know who it is, check the schedule for who is dispatching right now.";

export type HeaderFixField = "dispatcherName" | "make" | "model" | "year" | "unitNumber" | "odometer";

export interface HeaderFixValues {
  dispatcherName?: string;
  make?: string;
  model?: string;
  year?: string | number;
  unitNumber?: string;
  odometer?: string | number;
}

export interface HeaderFixDraft {
  id: string;
  dispatcherName: string;
  make: string;
  model: string;
  year: string;
  unitNumber?: string;
  odometer?: string | number;
  photos?: unknown;
  signatureDataUrl?: string;
  signedAt?: string;
  updatedAt?: string;
}

export interface HeaderFixOutbox {
  id: string;
  draftId: string;
  dispatcherName: string;
  make: string;
  model: string;
  year: number;
  unitNumber: string;
  odometer: number;
  photos: unknown[];
  signatureDataUrl?: string;
  signedAt?: string;
  createdAt?: string;
  capturedAt?: string;
  permanent?: boolean;
  lastError?: string;
  lastStatus?: number;
  nextAttemptAt: string;
  attempts?: number;
}

const LABEL_TO_FIELD: Record<string, HeaderFixField> = {
  dispatcher: "dispatcherName",
  make: "make",
  model: "model",
  year: "year",
  "unit number": "unitNumber",
  odometer: "odometer",
};

const FIELD_ORDER: HeaderFixField[] = ["dispatcherName", "unitNumber", "year", "make", "model", "odometer"];

const FIELD_LABEL: Record<HeaderFixField, string> = {
  dispatcherName: "Dispatcher",
  make: "Make",
  model: "Model",
  year: "Year",
  unitNumber: "Unit number",
  odometer: "Odometer",
};

/** Empty dispatcher stops the driver before Precheck and photos. */
export function dispatcherNameError(name: string | undefined): string | undefined {
  return (name ?? "").trim() ? undefined : DISPATCHER_REQUIRED_MESSAGE;
}

export function headerFixFieldLabel(field: HeaderFixField): string {
  return FIELD_LABEL[field];
}

function labelsFromMessage(message: string | undefined): string[] {
  const text = (message ?? "").trim();
  const missing = /^Missing required checkout fields(?::\s*(.*))?$/i.exec(text);
  if (!missing) return [];
  return (missing[1] || "")
    .split(",")
    .map((label) => label.trim().toLowerCase())
    .filter(Boolean);
}

function currentValue(
  field: HeaderFixField,
  current: HeaderFixValues
): string {
  if (field === "year") return current.year == null ? "" : String(current.year).trim();
  if (field === "odometer") return current.odometer == null ? "" : String(current.odometer).trim();
  return String(current[field] ?? "").trim();
}

/**
 * Header fields the driver can type in on a failed check. Company and unit ids
 * stay as they are; the odometer already has its own fix.
 */
export function missingCheckoutHeaderFixFields(
  message: string | undefined,
  current: HeaderFixValues = {},
  type?: unknown
): HeaderFixField[] {
  const dispatcherNeeded = dispatcherRequiredFor(type);
  const named = new Set(
    labelsFromMessage(message)
      .map((label) => LABEL_TO_FIELD[label])
      .filter((field): field is HeaderFixField => Boolean(field))
      .filter((field) => dispatcherNeeded || field !== "dispatcherName")
  );
  const blanks = FIELD_ORDER.filter((field) => {
    if (field === "dispatcherName" && !dispatcherNeeded) return false;
    if (field === "odometer") {
      if (current.odometer === undefined || current.odometer === "") return false;
      return !parseOdometerInput(current.odometer).ok;
    }
    return !currentValue(field, current);
  });
  if (named.size > 0) {
    return FIELD_ORDER.filter((field) => named.has(field) || blanks.includes(field));
  }
  // A queued check with no dispatcher still needs the box, even if the stored
  // error is an older generic refusal.
  if (
    dispatcherNeeded &&
    blanks.includes("dispatcherName") &&
    /missing required|dispatcher/i.test(message ?? "")
  ) {
    return ["dispatcherName", ...blanks.filter((field) => field !== "dispatcherName")];
  }
  if (blanks.includes("dispatcherName") && !(message ?? "").trim()) {
    return [];
  }
  return [];
}

/** Fields to show on a queued check that did not send. */
export function headerFixFieldsForQueuedCheck(item: {
  lastError?: string;
  dispatcherName?: string;
  make?: string;
  model?: string;
  year?: string | number;
  unitNumber?: string;
  odometer?: string | number;
  type?: unknown;
}): HeaderFixField[] {
  const fields = missingCheckoutHeaderFixFields(item.lastError, item, item.type);
  if (fields.length > 0) return fields;
  if (dispatcherRequiredFor(item.type) && !(item.dispatcherName ?? "").trim()) return ["dispatcherName"];
  if (item.odometer !== undefined && !parseOdometerInput(item.odometer).ok) return ["odometer"];
  return [];
}

/** True when this queued check is waiting on a header field the driver can fill. */
export function queuedCheckNeedsHeaderFix(item: {
  lastError?: string;
  dispatcherName?: string;
  make?: string;
  model?: string;
  year?: string | number;
  unitNumber?: string;
  odometer?: string | number;
  type?: unknown;
}): boolean {
  return headerFixFieldsForQueuedCheck(item).length > 0;
}

export function headerFixValuesError(
  fields: HeaderFixField[],
  values: HeaderFixValues
): string | undefined {
  if (fields.includes("dispatcherName") && dispatcherNameError(values.dispatcherName)) {
    return DISPATCHER_REQUIRED_MESSAGE;
  }
  for (const field of fields) {
    if (field === "dispatcherName") continue;
    if (!currentValue(field, values)) {
      return `Enter the ${FIELD_LABEL[field].toLowerCase()}.`;
    }
    if (field === "year") {
      const year = Number(String(values.year).trim());
      if (!Number.isFinite(year) || year < 1900) return "Enter the year.";
    }
    if (field === "odometer") {
      const parsed = parseOdometerInput(values.odometer);
      if (!parsed.ok) return parsed.message;
    }
  }
  return undefined;
}

function nextYear(current: string | number | undefined, typed: string | undefined): number {
  const raw = typed != null && typed.trim() ? typed.trim() : current == null ? "" : String(current);
  const year = Number(raw);
  return Number.isFinite(year) ? year : 0;
}

/**
 * Write the missing header onto the draft and the queued copy. Photos, signature,
 * signedAt, and the outbox key stay the same so the resend is the same check.
 * Earlier-day checks are included: this does not start a new draft.
 */
export function applyCheckoutHeaderFix<D extends HeaderFixDraft, I extends HeaderFixOutbox>(input: {
  draft?: D;
  item?: I;
  values: HeaderFixValues;
  nowIso?: string;
}): { draft?: D; item?: I } {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const dispatcherName = (
    input.values.dispatcherName ??
    input.item?.dispatcherName ??
    input.draft?.dispatcherName ??
    ""
  ).trim();
  const make = (input.values.make ?? input.item?.make ?? input.draft?.make ?? "").trim();
  const model = (input.values.model ?? input.item?.model ?? input.draft?.model ?? "").trim();
  const unitNumber = (
    input.values.unitNumber ??
    input.item?.unitNumber ??
    input.draft?.unitNumber ??
    ""
  ).trim();
  const year = nextYear(
    input.item?.year ?? input.draft?.year,
    input.values.year == null ? undefined : String(input.values.year)
  );
  const odometerRaw =
    input.values.odometer ?? input.item?.odometer ?? input.draft?.odometer;
  const parsedOdometer = parseOdometerInput(odometerRaw);
  const odometer = parsedOdometer.ok ? parsedOdometer.miles : undefined;

  const draft = input.draft
    ? {
        ...input.draft,
        dispatcherName,
        make,
        model,
        unitNumber: unitNumber || input.draft.unitNumber,
        year: year ? String(year) : input.draft.year,
        odometer: odometer != null ? String(odometer) : input.draft.odometer,
        updatedAt: nowIso,
      }
    : undefined;

  const item = input.item
    ? {
        ...input.item,
        dispatcherName,
        make,
        model,
        unitNumber: unitNumber || input.item.unitNumber,
        year: year || input.item.year,
        odometer: odometer ?? input.item.odometer,
        permanent: false,
        lastError: undefined,
        lastStatus: undefined,
        attempts: 0,
        nextAttemptAt: nowIso,
      }
    : undefined;

  return { draft, item };
}

/** After a header fix, the create body the server would accept, or the labels still missing. */
export function headerFixCreateReadiness(item: {
  companyId?: unknown;
  vehicleId?: unknown;
  unitNumber?: unknown;
  make?: unknown;
  model?: unknown;
  driverName?: unknown;
  dispatcherName?: unknown;
  year?: unknown;
  odometer?: unknown;
  type?: unknown;
}): { ok: true } | { ok: false; missing: string[]; error: string } {
  const missing = missingCheckoutFieldLabels(item);
  if (missing.length === 0) return { ok: true };
  return { ok: false, missing, error: missingCheckoutFieldsError(missing) };
}
