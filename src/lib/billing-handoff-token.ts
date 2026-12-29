import { createHmac, timingSafeEqual } from "crypto";
import {
  billingHandoffCheckoutPath,
  parseBillingAction,
  parseBillingDriverType,
  type BillingHandoffAction,
  type BillingHandoffState,
  type BillingDriverType,
} from "./billing-query";
import { billingHandoffErrorPath } from "./billing-handoff-error";
import { validateBillingReturnUrl } from "./billing-return-url";

export const HANDOFF_TTL_SEC = 30 * 60;
export const HANDOFF_COOKIE = "fc_billing_handoff";
const MAX_FUTURE_SKEW_SEC = 5 * 60;

export interface BillingHandoffPayload {
  driverId: string;
  driverName: string;
  driverType: BillingDriverType;
  action: BillingHandoffAction;
  unit?: string;
  returnUrl: string;
  exp: number;
}

export type HandoffVerifyFailure =
  | "missing_key"
  | "missing"
  | "malformed"
  | "bad_signature"
  | "expired"
  | "invalid_payload"
  | "invalid_return_url";

export type HandoffVerifyResult =
  | { ok: true; payload: BillingHandoffPayload }
  | { ok: false; reason: HandoffVerifyFailure };

function base64urlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function hmacSha256(secret: string, data: string): Buffer {
  return createHmac("sha256", secret).update(data).digest();
}

function signaturesMatch(expected: Buffer, actual: Buffer): boolean {
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

/** Unix seconds. Values larger than 1e12 are treated as milliseconds. */
export function handoffExpirySeconds(exp: unknown): number | null {
  const n = typeof exp === "number" ? exp : typeof exp === "string" ? Number(exp) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

export function signHandoffPayload(payload: BillingHandoffPayload, secret: string): string {
  const body = base64urlJson(payload);
  const sig = hmacSha256(secret, body).toString("base64url");
  return `${body}.${sig}`;
}

function parsePayload(raw: unknown): BillingHandoffPayload | { error: HandoffVerifyFailure } {
  if (!raw || typeof raw !== "object") return { error: "invalid_payload" };
  const row = raw as Record<string, unknown>;
  const driverId = typeof row.driverId === "string" ? row.driverId.trim() : "";
  const driverName = typeof row.driverName === "string" ? row.driverName.trim() : "";
  const driverType = parseBillingDriverType(row.driverType);
  const action = parseBillingAction(row.action);
  const unit = typeof row.unit === "string" && row.unit.trim() ? row.unit.trim() : undefined;
  const returnUrl = validateBillingReturnUrl(row.returnUrl);
  const exp = handoffExpirySeconds(row.exp);
  if (!driverId || !driverName || !driverType || !action || exp == null) {
    return { error: "invalid_payload" };
  }
  if (!returnUrl) return { error: "invalid_return_url" };
  return {
    driverId,
    driverName,
    driverType,
    action,
    ...(unit ? { unit } : {}),
    returnUrl,
    exp,
  };
}

export function verifyHandoffToken(
  token: string | null | undefined,
  secret: string | null | undefined,
  nowMs = Date.now()
): HandoffVerifyResult {
  if (!secret || !secret.trim()) return { ok: false, reason: "missing_key" };
  if (!token || typeof token !== "string" || !token.trim()) return { ok: false, reason: "missing" };
  const parts = token.trim().split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: "malformed" };
  const [body, sigPart] = parts;
  let actual: Buffer;
  try {
    actual = Buffer.from(sigPart, "base64url");
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const expected = hmacSha256(secret, body);
  if (!signaturesMatch(expected, actual)) return { ok: false, reason: "bad_signature" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const payload = parsePayload(parsed);
  if ("error" in payload) return { ok: false, reason: payload.error };
  const nowSec = Math.floor(nowMs / 1000);
  if (payload.exp <= nowSec) return { ok: false, reason: "expired" };
  if (payload.exp - nowSec > HANDOFF_TTL_SEC + MAX_FUTURE_SKEW_SEC) {
    return { ok: false, reason: "invalid_payload" };
  }
  return { ok: true, payload };
}

export function handoffStateFromPayload(payload: BillingHandoffPayload): BillingHandoffState {
  return {
    driverId: payload.driverId,
    driverName: payload.driverName,
    driverType: payload.driverType,
    action: payload.action,
    ...(payload.unit ? { unit: payload.unit } : {}),
    returnUrl: payload.returnUrl,
    ...(payload.action === "switch" ? { switchStep: 1 as const } : {}),
  };
}

export function handoffCookieMaxAge(payload: BillingHandoffPayload, nowMs = Date.now()): number {
  const remaining = payload.exp - Math.floor(nowMs / 1000);
  return Math.max(1, Math.min(HANDOFF_TTL_SEC, remaining));
}

export function handoffCookieOptions(maxAge: number) {
  return {
    httpOnly: true as const,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

/** Expire `fc_billing_handoff` so a later visit cannot stay on the Billing driver. */
export function clearHandoffCookieOptions() {
  return handoffCookieOptions(0);
}

export type HandoffExchangeResult =
  | {
      ok: true;
      dest: string;
      payload: BillingHandoffPayload;
      setCookie: true;
    }
  | {
      ok: false;
      dest: string;
      reason: HandoffVerifyFailure;
      setCookie: false;
      clearCookie: true;
    };

/** Decide the Checkout redirect for `?token=`. Failures never fall through to a silent login wall. */
export function exchangeHandoffToken(
  token: string | null | undefined,
  secret: string | null | undefined,
  returnUrl?: unknown,
  nowMs = Date.now()
): HandoffExchangeResult {
  const verified = verifyHandoffToken(token, secret, nowMs);
  if (!verified.ok) {
    return {
      ok: false,
      dest: billingHandoffErrorPath(verified.reason, returnUrl),
      reason: verified.reason,
      setCookie: false,
      clearCookie: true,
    };
  }
  return {
    ok: true,
    dest: billingHandoffCheckoutPath(handoffStateFromPayload(verified.payload)),
    payload: verified.payload,
    setCookie: true,
  };
}
