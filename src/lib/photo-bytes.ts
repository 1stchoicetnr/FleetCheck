import { getCache } from "@vercel/functions";
import { resizePhotoBytes } from "./photo-image";
import {
  PHOTO_THUMB_PX,
  photoByteCacheKey,
  photoFileVersion,
  storedPhotoFetchTarget,
} from "./photo-url";
import { blobAccessKind, readStoredPhotoBytes, type StoredPhotoBytes } from "./server/photo-store";

/** Runtime Cache item limit is 2 MB. Base64 plus JSON stays under that. */
const MAX_CACHED_BYTES = 1_200_000;
const CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;

export class PhotoMissingError extends Error {
  constructor() {
    super("Photo not found");
    this.name = "PhotoMissingError";
  }
}

export class PhotoUpstreamError extends Error {
  constructor() {
    super("Could not load stored photo");
    this.name = "PhotoUpstreamError";
  }
}

export type PhotoByteCache = {
  get(key: string): Promise<StoredPhotoBytes | null | undefined>;
  set(key: string, value: StoredPhotoBytes): Promise<void>;
};

export type LoadPhotoInput = {
  reportId: string;
  angle: string;
  stored: string;
  width?: number;
  requestUrl?: string;
  /** null skips the cache (tests and a cache that failed open). */
  cache?: PhotoByteCache | null;
  read?: (url: string) => Promise<StoredPhotoBytes>;
  resize?: (photo: StoredPhotoBytes, width: number) => Promise<StoredPhotoBytes>;
};

type CachedPhoto = { contentType: string; base64: string };

const inflight = new Map<string, Promise<StoredPhotoBytes>>();

function fromCached(value: unknown): StoredPhotoBytes | null {
  if (!value || typeof value !== "object") return null;
  const bag = value as { contentType?: unknown; base64?: unknown };
  if (typeof bag.base64 !== "string" || typeof bag.contentType !== "string" || !bag.base64) return null;
  return {
    contentType: bag.contentType,
    bytes: new Uint8Array(Buffer.from(bag.base64, "base64")),
  };
}

async function runtimePhotoCache(): Promise<PhotoByteCache> {
  let broken = false;
  const cache = () => {
    if (broken) return null;
    try {
      return getCache({ namespace: "inspekt-photos" });
    } catch {
      broken = true;
      return null;
    }
  };
  return {
    async get(key) {
      try {
        const hit = await cache()?.get(key);
        return fromCached(hit);
      } catch {
        broken = true;
        return null;
      }
    },
    async set(key, photo) {
      if (photo.bytes.byteLength > MAX_CACHED_BYTES) return;
      try {
        const base64 = Buffer.from(photo.bytes).toString("base64");
        if (base64.length > 1_800_000) return;
        const value: CachedPhoto = { contentType: photo.contentType, base64 };
        await cache()?.set(key, value, { ttl: CACHE_TTL_SECONDS, name: "checkout-photo" });
      } catch {
        broken = true;
      }
    },
  };
}

async function resolveCache(cache: PhotoByteCache | null | undefined): Promise<PhotoByteCache | null> {
  if (cache === null) return null;
  if (cache) return cache;
  try {
    return await runtimePhotoCache();
  } catch {
    return null;
  }
}

async function cacheGet(cache: PhotoByteCache | null, key: string): Promise<StoredPhotoBytes | null> {
  if (!cache) return null;
  try {
    const hit = await cache.get(key);
    if (!hit?.bytes?.byteLength) return null;
    return hit;
  } catch {
    return null;
  }
}

async function cacheSet(cache: PhotoByteCache | null, key: string, photo: StoredPhotoBytes): Promise<void> {
  if (!cache) return;
  try {
    await cache.set(key, photo);
  } catch {
    // A full cache, or local dev without Runtime Cache, still returns the bytes.
  }
}

async function readPhotoSource(stored: string, requestUrl?: string): Promise<StoredPhotoBytes> {
  if (stored.startsWith("data:")) {
    const match = stored.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) throw new PhotoMissingError();
    return { contentType: match[1], bytes: new Uint8Array(Buffer.from(match[2], "base64")) };
  }
  if (blobAccessKind(stored)) return readStoredPhotoBytes(stored);
  if (!requestUrl) throw new PhotoMissingError();
  const source = storedPhotoFetchTarget(stored, requestUrl);
  if (!source) throw new PhotoMissingError();
  const upstream = await fetch(source);
  if (!upstream.ok) throw new PhotoUpstreamError();
  const contentType = (upstream.headers.get("content-type") || "image/jpeg").split(";")[0].trim();
  return { bytes: new Uint8Array(await upstream.arrayBuffer()), contentType };
}

async function loadUncached(input: LoadPhotoInput, key: string, width: number | undefined): Promise<StoredPhotoBytes> {
  const cache = await resolveCache(input.cache);
  const hit = await cacheGet(cache, key);
  if (hit) return hit;
  if (width) {
    const full = await loadCachedPhotoBytes({ ...input, width: undefined });
    const resize = input.resize ?? resizePhotoBytes;
    let resized = full;
    try {
      resized = await resize(full, width);
    } catch {
      resized = full;
    }
    await cacheSet(cache, key, resized);
    return resized;
  }
  const read = input.read ?? ((stored: string) => readPhotoSource(stored, input.requestUrl));
  const loaded = await read(input.stored);
  await cacheSet(cache, key, loaded);
  return loaded;
}

/**
 * Photo bytes for one stored file. Auth stays in the route; this only runs after that.
 * The browser cache is private. This cache is the server Runtime Cache, keyed by the file version.
 */
export async function loadCachedPhotoBytes(input: LoadPhotoInput): Promise<StoredPhotoBytes> {
  const version = photoFileVersion(input.stored) || "none";
  const width = input.width === PHOTO_THUMB_PX ? PHOTO_THUMB_PX : undefined;
  const key = photoByteCacheKey(input.reportId, input.angle, version, width);
  if (input.read) return loadUncached(input, key, width);
  const pending = inflight.get(key);
  if (pending) return pending;
  const job = loadUncached(input, key, width);
  inflight.set(key, job);
  try {
    return await job;
  } finally {
    inflight.delete(key);
  }
}

/** One request shares bytes across the PDF and the Slack attachments. */
export function createPhotoSession(overrides?: Pick<LoadPhotoInput, "read" | "cache" | "resize">) {
  const memo = new Map<string, Promise<StoredPhotoBytes>>();
  return {
    load(input: { reportId: string; angle: string; stored: string; width?: number }): Promise<StoredPhotoBytes> {
      const memoKey = `${input.width ?? 0}\n${input.stored}`;
      const existing = memo.get(memoKey);
      if (existing) return existing;
      const pending = loadCachedPhotoBytes({ ...overrides, ...input }).catch((err: unknown) => {
        memo.delete(memoKey);
        throw err;
      });
      memo.set(memoKey, pending);
      return pending;
    },
  };
}
