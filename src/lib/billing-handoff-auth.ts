function pathFromUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value, "https://fleetcheck.local").pathname;
  } catch {
    return null;
  }
}

function isCheckoutPath(path: string | null): boolean {
  if (!path) return false;
  return path === "/" || path.startsWith("/checkout") || path.startsWith("/api/billing-handoff");
}

function isOfficePath(path: string | null): boolean {
  if (!path) return false;
  return (
    path.startsWith("/office") ||
    path.startsWith("/admin") ||
    path.startsWith("/dashboard") ||
    path.startsWith("/api/office")
  );
}

/**
 * Handoff identity wins on checkout and Billing handoff calls so a shared phone
 * records the check under the Driver Portal driver. Office pages keep the
 * existing FleetCheck login even if an old handoff cookie is still present.
 */
export function requestPrefersHandoffCookie(req: {
  url: string;
  headers: { get(name: string): string | null };
}): boolean {
  const path = pathFromUrl(req.url);
  if (isOfficePath(path)) return false;
  if (isCheckoutPath(path)) return true;
  if (
    path === "/api/checkout-reports" ||
    path === "/api/unit-sticker" ||
    (path?.startsWith("/api/checkout-reports/") &&
      (path.endsWith("/photos") || path.endsWith("/sent") || path.includes("/photos/")))
  ) {
    return true;
  }
  const referer = pathFromUrl(req.headers.get("referer") || req.headers.get("referrer"));
  if (isOfficePath(referer)) return false;
  return isCheckoutPath(referer);
}

/** Shared-phone rule: a valid handoff cookie wins only when the caller asks for it. */
export function chooseHandoffOrSession<T>(
  preferHandoff: boolean,
  handoff: T | null,
  session: T | null,
  open: T
): T {
  if (preferHandoff && handoff) return handoff;
  return session ?? handoff ?? open;
}
