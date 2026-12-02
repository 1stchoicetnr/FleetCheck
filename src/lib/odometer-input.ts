import { isMileageBlockMessage } from "./odometer-range.ts";

/**
 * Odometer readings are stored in an INT column. A decimal such as 0.36513
 * used to pass the form, then fail the insert and retry forever.
 */

export const ODOMETER_MAX = 2_000_000;

/** Server and outbox text. The phone treats this as something the driver can fix. */
export const ODOMETER_SERVER_MESSAGE = "Odometer must be a whole number, like 365130.";

/** Banner and stuck-screen copy for that refusal. */
export const ODOMETER_FIX_COPY =
  "Not sent. Here's what's missing: a whole-number odometer. Open the check and enter the mileage on the dash.";

export type OdometerRejectReason = "empty" | "negative" | "decimal" | "invalid" | "high";

export type ParsedOdometer =
  | { ok: true; miles: number }
  | { ok: false; reason: OdometerRejectReason; message: string };

export class OdometerInputError extends Error {
  readonly status = 400;
  constructor(message = ODOMETER_SERVER_MESSAGE) {
    super(message);
    this.name = "OdometerInputError";
  }
}

function emptyResult(): ParsedOdometer {
  return { ok: false, reason: "empty", message: "Enter the odometer reading." };
}

function negativeResult(): ParsedOdometer {
  return {
    ok: false,
    reason: "negative",
    message: "Odometer must be a whole number. Negative readings aren't accepted.",
  };
}

function highResult(): ParsedOdometer {
  return {
    ok: false,
    reason: "high",
    message: "That odometer is too high. Enter the mileage on the dash (2,000,000 or less).",
  };
}

function invalidResult(): ParsedOdometer {
  return { ok: false, reason: "invalid", message: ODOMETER_SERVER_MESSAGE };
}

function milesInRange(digits: string): number | null {
  if (!/^\d+$/.test(digits)) return null;
  const normalized = digits.replace(/^0+(?=\d)/, "");
  if (normalized.length > 7) return null;
  const miles = Number(normalized);
  if (!Number.isSafeInteger(miles) || miles > ODOMETER_MAX) return null;
  return miles;
}

/** Digits with the dot removed, when that mileage is one a driver could have meant. */
function decimalSuggestion(raw: string): string | null {
  const compact = raw.replace(/,/g, "").replace(/\s/g, "");
  const dot = compact.indexOf(".");
  if (dot < 0) return null;
  const before = compact.slice(0, dot).replace(/\D/g, "");
  const after = compact.slice(dot + 1).replace(/\D/g, "");
  const combined = `${before}${after}`.replace(/^0+(?=\d)/, "");
  const combinedMiles = milesInRange(combined);
  if (combinedMiles != null) return combinedMiles.toLocaleString("en-US");
  const head = before.replace(/^0+(?=\d)/, "") || (before ? "0" : "");
  const headMiles = milesInRange(head);
  if (headMiles != null) return headMiles.toLocaleString("en-US");
  return null;
}

function decimalResult(raw: string): ParsedOdometer {
  const shown = decimalSuggestion(raw);
  if (shown) {
    return {
      ok: false,
      reason: "decimal",
      message: `Odometer must be a whole number. Did you mean ${shown}?`,
    };
  }
  return { ok: false, reason: "decimal", message: ODOMETER_SERVER_MESSAGE };
}

function fromDigitString(digits: string): ParsedOdometer {
  const normalized = digits.replace(/^0+(?=\d)/, "");
  if (!/^\d+$/.test(normalized)) return invalidResult();
  if (normalized.length > 7) return highResult();
  const miles = Number(normalized);
  if (!Number.isSafeInteger(miles) || miles > ODOMETER_MAX) return highResult();
  return { ok: true, miles };
}

/** Accept digits and thousands commas. Reject decimals, negatives, and readings over 2,000,000. */
export function parseOdometerInput(value: unknown): ParsedOdometer {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return invalidResult();
    if (value < 0) return negativeResult();
    if (!Number.isInteger(value)) return decimalResult(String(value));
    if (value > ODOMETER_MAX) return highResult();
    return { ok: true, miles: value };
  }
  if (typeof value !== "string") {
    if (value == null) return emptyResult();
    return invalidResult();
  }
  const trimmed = value.trim();
  if (!trimmed) return emptyResult();
  if (trimmed.startsWith("-")) return negativeResult();
  if (trimmed.includes(".")) return decimalResult(trimmed);
  const digits = trimmed.replace(/,/g, "");
  if (!/^\d+$/.test(digits)) return invalidResult();
  return fromDigitString(digits);
}

/** Inline message for the start form. Empty stays quiet until the driver tries to continue. */
export function odometerStartError(value: string, showEmpty: boolean): string | undefined {
  const parsed = parseOdometerInput(value);
  if (parsed.ok) return undefined;
  if (parsed.reason === "empty" && !showEmpty) return undefined;
  return parsed.message;
}

/**
 * Refusal for checkout create. Empty is left to the missing-fields check.
 * Any other bad reading uses one message the phone already knows how to fix.
 */
export function serverOdometerError(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = parseOdometerInput(value);
  if (parsed.ok || parsed.reason === "empty") return null;
  return ODOMETER_SERVER_MESSAGE;
}

/** Whole miles for the integer column. Throws before a query can see a decimal. */
export function odometerForStorage(value: unknown): number {
  const parsed = parseOdometerInput(value);
  if (!parsed.ok) throw new OdometerInputError();
  return parsed.miles;
}

export function isOdometerFixableMessage(message: string | undefined): boolean {
  const text = (message ?? "").trim();
  if (!text) return false;
  if (isMileageBlockMessage(text)) return true;
  return /^odometer must be a whole number\b/i.test(text) || /whole-number odometer/i.test(text);
}

/** True when this queued check cannot be inserted until the driver changes the mileage. */
export function outboxOdometerNeedsFix(message: string | undefined, odometer: unknown): boolean {
  if (isOdometerFixableMessage(message)) return true;
  if (!message || odometer === undefined) return false;
  return !parseOdometerInput(odometer).ok;
}

/** Postgres 22P02 from an INT column. The client must not see this as a bare 500. */
export function isIntegerSyntaxDbError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const bag = err as {
    code?: unknown;
    message?: unknown;
    cause?: { code?: unknown; message?: unknown };
  };
  const code = bag.code ?? bag.cause?.code;
  const message =
    typeof bag.message === "string"
      ? bag.message
      : typeof bag.cause?.message === "string"
        ? bag.cause.message
        : "";
  return code === "22P02" && /invalid input syntax for type integer/i.test(message);
}

/**
 * Safe body for a create failure the driver can fix. Null lets the normal
 * error handler send the generic 500.
 */
export function driverSafeCreateError(
  err: unknown,
  fallback: string
): { status: number; error: string } | null {
  if (err instanceof OdometerInputError) return { status: 400, error: err.message };
  if (fallback === "Failed to create report" && isIntegerSyntaxDbError(err)) {
    return { status: 400, error: ODOMETER_SERVER_MESSAGE };
  }
  return null;
}
