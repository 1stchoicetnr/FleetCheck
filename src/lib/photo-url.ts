import type { CheckoutReport, VehiclePhoto } from "./types";

/** Office grids ask for this width. The full photo is the same URL without `w`. */
export const PHOTO_THUMB_PX = 400;

/** Browser-only. A shared CDN must not store these private photos. */
export const PHOTO_BROWSER_CACHE_IMMUTABLE = "private, max-age=31536000, immutable";
export const PHOTO_BROWSER_CACHE_SHORT = "private, max-age=60";
export const PHOTO_SHARED_CACHE_CONTROL = "no-store";

function fnv1a(text: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** A stored file the browser URL can version. Placeholders and example art stay unversioned. */
function versionedPhotoStored(stored: string): boolean {
  if (stored === "stored") return false;
  if (stored.startsWith("/photo-examples/")) return false;
  if (stored.startsWith("/api/checkout-reports/")) return false;
  return (
    stored.startsWith("https://") ||
    stored.startsWith("http://") ||
    stored.startsWith("data:") ||
    stored.startsWith("/api/shared-files/")
  );
}

/** Sample a data URL so a retake changes the version without hashing the whole file. */
function versionSource(stored: string): string {
  if (!stored.startsWith("data:")) return stored;
  const comma = stored.indexOf(",");
  const payload = comma >= 0 ? stored.slice(comma + 1) : stored;
  const mid = Math.max(0, Math.floor(payload.length / 2) - 16);
  return `${payload.length}:${payload.slice(0, 48)}:${payload.slice(mid, mid + 32)}:${payload.slice(-32)}`;
}

/**
 * Stable version of the stored file (blob pathname, shared-file path, or data URL).
 * Empty when there is nothing to bust a browser cache with.
 */
export function photoFileVersion(stored: string | undefined | null): string {
  if (!stored || !versionedPhotoStored(stored)) return "";
  const source = versionSource(stored);
  return fnv1a(source, 0x811c9dc5).toString(36) + fnv1a(source, 0x811c9dc5 ^ 0x9e3779b9).toString(36);
}

/** Server cache key: report, angle, file version, and an optional thumbnail width. */
export function photoByteCacheKey(
  reportId: string,
  angle: string,
  version: string,
  width?: number
): string {
  const base = `${encodeURIComponent(reportId)}/${encodeURIComponent(angle)}/${version || "none"}`;
  return width ? `${base}/w${width}` : base;
}

export function photoCacheHeaders(immutable: boolean): Record<string, string> {
  return {
    "Cache-Control": immutable ? PHOTO_BROWSER_CACHE_IMMUTABLE : PHOTO_BROWSER_CACHE_SHORT,
    "CDN-Cache-Control": PHOTO_SHARED_CACHE_CONTROL,
    "Vercel-CDN-Cache-Control": PHOTO_SHARED_CACHE_CONTROL,
  };
}

export function photoRequestWantsThumb(width: string | null): boolean {
  return width === String(PHOTO_THUMB_PX);
}

/** Immutable only when the URL version matches the file now stored. */
export function photoResponseIsImmutable(
  stored: string | undefined,
  requestedVersion: string | null
): boolean {
  const version = photoFileVersion(stored);
  return Boolean(version) && requestedVersion === version;
}

/** Browser-facing photo address. The stored blob URL stays on the server. */
export function clientPhotoSrc(reportId: string, angle: string, stored: string | undefined): string {
  if (!stored) return "";
  if (stored.startsWith("/photo-examples/")) return stored;
  if (stored.startsWith("/api/checkout-reports/")) return stored;
  const base = `/api/checkout-reports/${encodeURIComponent(reportId)}/photos/${encodeURIComponent(angle)}`;
  const version = photoFileVersion(stored);
  return version ? `${base}?v=${version}` : base;
}

/** Grid thumbnail. Full size is the same address without `w`. Non-photo URLs stay as they are. */
export function photoThumbSrc(src: string, width = PHOTO_THUMB_PX): string {
  if (!src.startsWith("/api/checkout-reports/") || !src.includes("/photos/")) return src;
  if (/(?:^|[?&])w=/.test(src)) return src;
  return `${src}${src.includes("?") ? "&" : "?"}w=${width}`;
}

/** Replace stored photo addresses before a report is sent to the browser. */
export function toClientReport<T extends Pick<CheckoutReport, "id" | "photos">>(report: T): T {
  return {
    ...report,
    photos: report.photos.map((photo) => ({
      ...photo,
      dataUrl: clientPhotoSrc(report.id, photo.angle, photo.dataUrl),
    })),
  };
}

export function sameDriverName(left?: string | null, right?: string | null): boolean {
  const a = (left || "").trim().toLowerCase();
  const b = (right || "").trim().toLowerCase();
  return a.length > 0 && a === b;
}

/**
 * Who may load a checkout photo.
 * Office, Manager, and Owner may, inside their fleets.
 * The driver named on the check may.
 * Another signed-in driver may only when they are allowed to check that unit,
 * so the next driver can still see the previous photos.
 */
export function photoViewKind(
  role: string | null | undefined,
  viewerName: string | null | undefined,
  driverName: string | null | undefined
): "office" | "submitter" | "next-driver" | "deny" {
  if (role === "office" || role === "manager" || role === "owner") return "office";
  if (role === "driver") {
    return sameDriverName(viewerName, driverName) ? "submitter" : "next-driver";
  }
  return "deny";
}

/** Remote photo bytes the server may fetch. Anything else stays unread. */
export function storedPhotoFetchTarget(stored: string, requestUrl: string): string | null {
  if (stored.startsWith("/photo-examples/") || stored.startsWith("/api/shared-files/")) {
    if (stored.includes("..") || stored.includes("\\") || stored.includes("://")) return null;
    return new URL(stored, requestUrl).toString();
  }
  let url: URL;
  try {
    url = new URL(stored);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (host !== "blob.vercel-storage.com" && !host.endsWith(".blob.vercel-storage.com")) {
    return null;
  }
  return url.toString();
}

export function priorReportForClient(report: CheckoutReport): CheckoutReport {
  const next = toClientReport(report);
  delete next.signatureDataUrl;
  return next;
}

export type ClientVehiclePhoto = VehiclePhoto;
