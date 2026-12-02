import assert from "node:assert/strict";
import test from "node:test";
import { createPhotoSession, loadCachedPhotoBytes, type PhotoByteCache } from "./photo-bytes.ts";
import { photoByteCacheKey, photoFileVersion } from "./photo-url.ts";
import { loadCheckoutThreadFiles } from "./server/slack-thread-files.ts";
import type { CheckoutReport, PhotoAngle } from "./types.ts";
import type { StoredPhotoBytes } from "./server/photo-store.ts";

const JPEG =
  "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAGAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCEALQD/9k=";

function jpegBytes(): StoredPhotoBytes {
  return { bytes: new Uint8Array(Buffer.from(JPEG, "base64")), contentType: "image/jpeg" };
}

function memoryCache(): PhotoByteCache & { keys: string[] } {
  const store = new Map<string, StoredPhotoBytes>();
  return {
    keys: [],
    async get(key) {
      return store.get(key) ?? null;
    },
    async set(key, value) {
      this.keys.push(key);
      store.set(key, value);
    },
  };
}

const STORED = "https://abc.private.blob.vercel-storage.com/orgs/o/checks/r/front-aaa.jpg";
const RETAKE = "https://abc.private.blob.vercel-storage.com/orgs/o/checks/r/front-bbb.jpg";

test("cached photo bytes are reused until the stored file version changes", async () => {
  const cache = memoryCache();
  let reads = 0;
  const read = async () => {
    reads += 1;
    return jpegBytes();
  };
  const first = await loadCachedPhotoBytes({
    reportId: "r1",
    angle: "front",
    stored: STORED,
    cache,
    read,
  });
  const second = await loadCachedPhotoBytes({
    reportId: "r1",
    angle: "front",
    stored: STORED,
    cache,
    read,
  });
  assert.equal(reads, 1);
  assert.equal(second.bytes.byteLength, first.bytes.byteLength);
  assert.deepEqual(cache.keys, [photoByteCacheKey("r1", "front", photoFileVersion(STORED))]);
  await loadCachedPhotoBytes({
    reportId: "r1",
    angle: "front",
    stored: RETAKE,
    cache,
    read,
  });
  assert.equal(reads, 2);
});

test("a thumbnail is cached apart from the full photo and does not read the file twice", async () => {
  const cache = memoryCache();
  let reads = 0;
  const read = async () => {
    reads += 1;
    return jpegBytes();
  };
  const thumb = await loadCachedPhotoBytes({
    reportId: "r1",
    angle: "front",
    stored: STORED,
    width: 400,
    cache,
    read,
    resize: async () => ({ bytes: Uint8Array.from([9, 9]), contentType: "image/jpeg" }),
  });
  assert.deepEqual(Array.from(thumb.bytes), [9, 9]);
  const again = await loadCachedPhotoBytes({
    reportId: "r1",
    angle: "front",
    stored: STORED,
    width: 400,
    cache,
    read,
    resize: async () => {
      throw new Error("should use the thumbnail cache");
    },
  });
  assert.deepEqual(Array.from(again.bytes), [9, 9]);
  const full = await loadCachedPhotoBytes({
    reportId: "r1",
    angle: "front",
    stored: STORED,
    cache,
    read,
  });
  assert.equal(full.bytes.byteLength, jpegBytes().bytes.byteLength);
  assert.equal(reads, 1);
  assert.equal(cache.keys.some((key) => key.endsWith("/w400")), true);
  assert.equal(cache.keys.some((key) => !key.endsWith("/w400")), true);
});

test("photo check and a second pass share one read of each stored file", async () => {
  let reads = 0;
  const session = createPhotoSession({
    cache: null,
    read: async () => {
      reads += 1;
      return jpegBytes();
    },
  });
  const first = await session.load({ reportId: "r1", angle: "front", stored: STORED });
  const second = await session.load({ reportId: "r1", angle: "photo", stored: STORED });
  assert.equal(reads, 1);
  assert.equal(second.bytes.byteLength, first.bytes.byteLength);
});

test("a missing cache still returns the photo", async () => {
  const loaded = await loadCachedPhotoBytes({
    reportId: "r1",
    angle: "rear",
    stored: STORED,
    cache: {
      async get() {
        throw new Error("cache down");
      },
      async set() {
        throw new Error("cache down");
      },
    },
    read: async () => jpegBytes(),
  });
  assert.equal(loaded.contentType, "image/jpeg");
});

function report(photos: CheckoutReport["photos"]): CheckoutReport {
  return {
    id: "cr-files",
    companyId: "company-rad-cab",
    vehicleId: "vehicle-12",
    unitNumber: "12",
    plate: "RAD12",
    year: 2022,
    make: "Toyota",
    model: "Camry",
    odometer: 145900,
    driverName: "Ada Lovelace",
    dispatcherName: "Pat",
    type: "check_out",
    photos,
    status: "complete",
    completedAt: "2026-10-21T19:40:00.000Z",
    reviewStatus: "pending",
    flagged: false,
    synced: true,
    createdAt: "2026-10-21T19:40:00.000Z",
  };
}

test("the slack pdf and the photo attachments read each stored photo once", async () => {
  const front = "https://abc.private.blob.vercel-storage.com/orgs/o/checks/r/front-once.jpg";
  const rear = "https://abc.private.blob.vercel-storage.com/orgs/o/checks/r/rear-once.jpg";
  const reads: string[] = [];
  const files = await loadCheckoutThreadFiles(
    report([
      { angle: "front" as PhotoAngle, dataUrl: front, capturedAt: "2026-10-21T19:40:00.000Z" },
      { angle: "rear" as PhotoAngle, dataUrl: rear, capturedAt: "2026-10-21T19:40:00.000Z" },
    ]),
    ["pdf", "front", "rear"],
    undefined,
    {
      cache: null,
      readPhoto: async (url) => {
        reads.push(url);
        return jpegBytes();
      },
    }
  );
  assert.equal(reads.length, 2);
  assert.deepEqual(reads.slice().sort(), [front, rear].sort());
  assert.equal(files.length, 3);
  assert.equal(files[0]?.contentType, "application/pdf");
  assert.ok((files[0]?.bytes.byteLength ?? 0) > 100);
  assert.equal(files[1]?.contentType, "image/jpeg");
  assert.equal(files[2]?.contentType, "image/jpeg");
});
