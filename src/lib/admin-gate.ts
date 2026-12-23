import type { MemberRole } from "./server/member-role";
import { verifyOfficeToken } from "./server/office-token";

/** Manager and Owner sessions may open /admin pages, including Add Vehicle. */
export function sessionMayOpenAdminPages(role: MemberRole | null | undefined): boolean {
  return role === "manager" || role === "owner";
}

/**
 * /admin is open to a valid legacy Office PIN cookie, or a signed-in Manager
 * or Owner. Driver, Office, and signed-out visitors stay out.
 */
export async function adminPageAllowed(input: {
  officeCookie?: string | null;
  sessionCookie?: string | null;
  lookupSessionRole: (sessionToken: string) => Promise<MemberRole | null>;
}): Promise<boolean> {
  if (await verifyOfficeToken(input.officeCookie)) return true;
  const token = input.sessionCookie?.trim() || "";
  if (!token) return false;
  try {
    return sessionMayOpenAdminPages(await input.lookupSessionRole(token));
  } catch {
    return false;
  }
}

export function adminDeniedRedirect(pathname: string): string {
  return `/office?next=${encodeURIComponent(pathname)}`;
}
