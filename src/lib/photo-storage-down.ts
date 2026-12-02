/** Returned to the phone when Vercel Blob cannot store a photo. Never a 403. */
export const PHOTO_STORAGE_DOWN_CODE = "PHOTO_STORAGE_DOWN";

/** Exact words the driver sees. The check stays queued on the phone. */
export const PHOTO_STORAGE_DRIVER_COPY =
  "Photo storage is down right now. Your check is saved on this phone and will send automatically. Don't redo it.";

export class PhotoStorageDownError extends Error {
  readonly status = 503;
  readonly code = PHOTO_STORAGE_DOWN_CODE;
  readonly reason: string;

  constructor(reason: string) {
    super(PHOTO_STORAGE_DRIVER_COPY);
    this.name = "PhotoStorageDownError";
    this.reason = reason;
  }
}

const STORAGE_DOWN_NAMES = new Set([
  "BlobStoreSuspendedError",
  "BlobServiceNotAvailable",
  "BlobStoreNotFoundError",
  "BlobUnknownError",
]);

const NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

const NETWORK_MESSAGES = [
  "fetch failed",
  "failed to fetch",
  "network error",
  "network request failed",
  "socket hang up",
  "terminated",
];

type ErrorBag = {
  name: string;
  message: string;
  status?: number;
  code?: string;
  cause?: unknown;
};

function readBag(err: unknown): ErrorBag | null {
  if (!err || typeof err !== "object") return null;
  const bag = err as Record<string, unknown>;
  const status =
    typeof bag.status === "number"
      ? bag.status
      : typeof bag.statusCode === "number"
        ? bag.statusCode
        : undefined;
  return {
    name: typeof bag.name === "string" ? bag.name : "",
    message: typeof bag.message === "string" ? bag.message : "",
    status,
    code: typeof bag.code === "string" ? bag.code : undefined,
    cause: bag.cause,
  };
}

/** True when Blob itself is suspended, returning 5xx, or unreachable. */
export function isBlobStorageDown(err: unknown, depth = 0): boolean {
  if (depth > 4) return false;
  const bag = readBag(err);
  if (!bag) return false;
  if (STORAGE_DOWN_NAMES.has(bag.name)) return true;
  if (/store has been suspended/i.test(bag.message)) return true;
  if (/blob service is currently not available/i.test(bag.message)) return true;
  if (/this store does not exist/i.test(bag.message)) return true;
  if (typeof bag.status === "number" && bag.status >= 500) return true;
  if (bag.code && NETWORK_CODES.has(bag.code)) return true;
  if (bag.name === "TimeoutError" || bag.name === "AbortError") return true;
  const lower = bag.message.toLowerCase();
  if (NETWORK_MESSAGES.some((item) => lower.includes(item))) return true;
  if (bag.cause && bag.cause !== err) return isBlobStorageDown(bag.cause, depth + 1);
  return false;
}

/** Short reason safe to put in Ashley's DM. Tokens and URLs are left out. */
export function blobFailureReason(err: unknown): string {
  const messages: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; current && depth < 4 && !seen.has(current); depth += 1) {
    seen.add(current);
    const bag = readBag(current);
    if (!bag) break;
    if (bag.message) messages.push(bag.message);
    current = bag.cause;
  }
  const joined = messages.join(" ");
  if (/store has been suspended/i.test(joined)) return "This store has been suspended";
  if (/blob service is currently not available/i.test(joined)) return "The blob service is currently not available";
  if (/this store does not exist/i.test(joined)) return "This store does not exist";
  const cleaned = joined
    .replace(/bearer\s+\S+/gi, "")
    .replace(/vercel_blob_rw_[A-Za-z0-9_]+/gi, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || "unavailable").slice(0, 140);
}

export function toPhotoStorageDownError(err: unknown): PhotoStorageDownError | null {
  if (err instanceof PhotoStorageDownError) return err;
  if (!isBlobStorageDown(err)) return null;
  return new PhotoStorageDownError(blobFailureReason(err));
}

export function photoStorageClientBody(
  err: unknown
): { status: 503; error: string; code: typeof PHOTO_STORAGE_DOWN_CODE } | null {
  if (!toPhotoStorageDownError(err)) return null;
  return {
    status: 503,
    error: PHOTO_STORAGE_DRIVER_COPY,
    code: PHOTO_STORAGE_DOWN_CODE,
  };
}

export function isPhotoStorageDownMessage(message: string | undefined | null): boolean {
  const text = (message ?? "").trim();
  if (!text) return false;
  return (
    text === PHOTO_STORAGE_DOWN_CODE ||
    text === PHOTO_STORAGE_DRIVER_COPY ||
    text.includes(PHOTO_STORAGE_DOWN_CODE)
  );
}
