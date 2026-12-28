import { CHECKOUT_ACCOUNT_MESSAGE } from "../checkout-account";
import { HANDOFF_COOKIE, verifyHandoffToken } from "../billing-handoff-token";
import { billingSyncApiKey } from "./billing-config";
import { getUser } from "./org-data";
import { orgFromSession } from "./org-scope";
import { assertOfficePin, isOfficeRequest } from "./office-pin";
import { AuthError } from "./auth-accounts";
import { extendSession, getSession } from "./auth-store";
import { hashSecret, SESSION_COOKIE, SESSION_MAX_AGE_SEC, sessionNeedsRenewal } from "./auth-tokens";
import { isMemberRole, type MemberRole } from "./member-role";
import { pgDb, pgMigrateAndSeed } from "./postgres-store";

export type RequestAuth = {
  orgId: string;
  userId: string | null;
  role: MemberRole | null;
  source: "session" | "open" | "pin" | "handoff";
  name?: string;
  email?: string;
  billingDriverId?: string;
  billingDriverType?: "lease" | "hourly";
};

function cookieValue(req: Request, name: string): string | undefined {
  const raw = req.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

function openAuth(): RequestAuth {
  return {
    orgId: orgFromSession(),
    userId: null,
    role: null,
    source: "open",
  };
}

function handoffAuth(req: Request): RequestAuth | null {
  const cookie = cookieValue(req, HANDOFF_COOKIE);
  if (!cookie) return null;
  const verified = verifyHandoffToken(cookie, billingSyncApiKey());
  if (!verified.ok) return null;
  return {
    orgId: orgFromSession(),
    userId: `billing:${verified.payload.driverId}`,
    role: "driver",
    source: "handoff",
    name: verified.payload.driverName,
    email: "",
    billingDriverId: verified.payload.driverId,
    billingDriverType: verified.payload.driverType,
  };
}

/** Read the session cookie. A missing or expired cookie leaves the request open. */
export async function resolveRequestAuth(req: Request): Promise<RequestAuth> {
  const token = cookieValue(req, SESSION_COOKIE);
  if (token) {
    await pgMigrateAndSeed();
    const db = pgDb();
    const session = await getSession(db, hashSecret(token));
    if (session && isMemberRole(session.role)) {
      const user = await getUser(db, session.org_id, session.user_id);
      if (user && user.active !== false) {
        return {
          orgId: session.org_id,
          userId: session.user_id,
          role: session.role,
          source: "session",
          name: String(user.name),
          email: String(user.email),
        };
      }
    }
  }
  return handoffAuth(req) ?? openAuth();
}

export async function orgIdFromRequest(req: Request): Promise<string> {
  return (await resolveRequestAuth(req)).orgId;
}

export async function openAuthDb() {
  await pgMigrateAndSeed();
  return pgDb();
}

export function sessionGrantsOffice(auth: RequestAuth): boolean {
  return auth.role === "office" || auth.role === "manager" || auth.role === "owner";
}

export function sessionGrantsPeople(auth: RequestAuth): boolean {
  return auth.role === "manager" || auth.role === "owner";
}

export function sessionGrantsUnitEdit(auth: RequestAuth): boolean {
  return auth.role === "manager" || auth.role === "owner";
}

/** Owner session, or the office PIN, which stands in for an owner. */
export function canViewArchivedRecords(auth: RequestAuth): boolean {
  return auth.role === "owner" || auth.source === "pin";
}

/** Office or owner session, or the office PIN while no owner has a password. */
export async function assertOfficeAccess(req: Request): Promise<RequestAuth> {
  const auth = await resolveRequestAuth(req);
  if (sessionGrantsOffice(auth)) return auth;
  await assertOfficePin(req);
  return { ...auth, role: "office", source: "pin" };
}

/** Owner session, or the office PIN while no owner has a password. */
const CHECKOUT_ROLES: MemberRole[] = ["driver", "office", "manager", "owner"];

/** Create, photo, and sent calls: signed-in Driver, Office, Manager, or Owner only. */
export async function assertCheckoutSubmitter(req: Request): Promise<RequestAuth> {
  const auth = await resolveRequestAuth(req);
  if (!auth.userId || !auth.role || !CHECKOUT_ROLES.includes(auth.role)) {
    throw new AuthError(CHECKOUT_ACCOUNT_MESSAGE, 401);
  }
  return auth;
}

/** Lists and photo reads: an approved person, with a shorter message than checkout submit. */
export async function assertApprovedUser(req: Request): Promise<RequestAuth> {
  const auth = await resolveRequestAuth(req);
  if (!auth.userId || !auth.role || !CHECKOUT_ROLES.includes(auth.role)) {
    throw new AuthError("Sign in required.", 401);
  }
  return auth;
}

export async function assertOwnerAccess(req: Request): Promise<RequestAuth> {
  const auth = await resolveRequestAuth(req);
  if (auth.role === "owner") return auth;
  if (await isOfficeRequest(req)) return { ...auth, role: "owner", source: "pin" };
  throw new AuthError("Owner access is required.", 401);
}

/** Manager or owner. The office PIN still stands in for an owner while it is open. */
export async function assertPeopleAccess(req: Request): Promise<RequestAuth> {
  const auth = await resolveRequestAuth(req);
  if (sessionGrantsPeople(auth)) return auth;
  if (await isOfficeRequest(req)) return { ...auth, role: "owner", source: "pin" };
  throw new AuthError("Manager access is required.", 401);
}

/**
 * Every app open pushes a session that is past its halfway point out another
 * 14 days. Returns the token when the cookie should be set again.
 */
export async function renewSessionIfOld(req: Request): Promise<string | null> {
  const token = cookieValue(req, SESSION_COOKIE);
  if (!token) return null;
  const db = pgDb();
  const hash = hashSecret(token);
  const session = await getSession(db, hash);
  if (!session || !sessionNeedsRenewal(session.expires_at as unknown as string | Date)) return null;
  await extendSession(db, hash, new Date(Date.now() + SESSION_MAX_AGE_SEC * 1000).toISOString());
  return token;
}
