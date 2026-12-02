import { readFile } from "node:fs/promises";
import path from "node:path";
import { imageSizeFromDataUrl } from "../image-size";
import type { CheckoutPdfOptions } from "../pdf";
import { createPhotoSession, loadCachedPhotoBytes } from "../photo-bytes";
import { blobAccessKind, type StoredPhotoBytes } from "./photo-store";
import type { CheckoutReport } from "../types";

type PhotoLoader = (stored: string, slot: string) => Promise<StoredPhotoBytes | undefined>;

class ServerFileReader {
  result: string | ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;

  readAsDataURL(blob: Blob): void {
    blob
      .arrayBuffer()
      .then((buffer) => {
        const type = blob.type || "application/octet-stream";
        this.result = `data:${type};base64,${Buffer.from(buffer).toString("base64")}`;
        this.onload?.();
      })
      .catch((error) => this.onerror?.(error));
  }
}

class ServerImage {
  naturalWidth = 0;
  naturalHeight = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;

  set src(value: string) {
    const size = imageSizeFromDataUrl(value);
    if (!size || size.width < 1 || size.height < 1) {
      queueMicrotask(() => this.onerror?.());
      return;
    }
    this.naturalWidth = size.width;
    this.naturalHeight = size.height;
    queueMicrotask(() => this.onload?.());
  }
}

function installPdfPolyfills(): void {
  const globals = globalThis as { FileReader?: unknown; Image?: unknown };
  if (typeof globals.FileReader === "undefined") {
    globals.FileReader = ServerFileReader;
  }
  if (typeof globals.Image === "undefined") {
    globals.Image = ServerImage;
  }
}

async function defaultLogoDataUrl(): Promise<string | undefined> {
  try {
    const file = await readFile(path.join(process.cwd(), "public/icons/icon-192.png"));
    return `data:image/png;base64,${file.toString("base64")}`;
  } catch {
    return undefined;
  }
}

function photoDataUrl(bytes: Uint8Array, contentType: string): string {
  const type = contentType.startsWith("image/") ? contentType : "image/jpeg";
  return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
}

async function defaultLoadPhoto(reportId: string, stored: string, slot: string): Promise<StoredPhotoBytes> {
  return loadCachedPhotoBytes({ reportId, angle: slot, stored });
}

/** Turn stored blob addresses into data URLs before the shared PDF builder runs. */
async function embedStoredPhotos(report: CheckoutReport, loadPhoto?: PhotoLoader): Promise<CheckoutReport> {
  const photos = await Promise.all(
    report.photos.map(async (photo) => {
      if (!photo.dataUrl || !blobAccessKind(photo.dataUrl)) return photo;
      const loaded = loadPhoto
        ? await loadPhoto(photo.dataUrl, photo.angle)
        : await defaultLoadPhoto(report.id, photo.dataUrl, photo.angle);
      if (!loaded) return photo;
      return { ...photo, dataUrl: photoDataUrl(loaded.bytes, loaded.contentType) };
    })
  );
  let signatureDataUrl = report.signatureDataUrl;
  if (signatureDataUrl && blobAccessKind(signatureDataUrl)) {
    const loaded = loadPhoto
      ? await loadPhoto(signatureDataUrl, "signature")
      : await defaultLoadPhoto(report.id, signatureDataUrl, "signature");
    if (loaded) signatureDataUrl = photoDataUrl(loaded.bytes, loaded.contentType);
  }
  return { ...report, photos, signatureDataUrl };
}

/** Stored private-blob address -> data URL, read on the server. Anything else is left alone. */
async function embedStoredSrc(
  reportId: string,
  src: string | undefined,
  loadPhoto?: PhotoLoader
): Promise<string | undefined> {
  if (!src || !blobAccessKind(src)) return src;
  try {
    const loaded = loadPhoto ? await loadPhoto(src, "compare") : await defaultLoadPhoto(reportId, src, "compare");
    if (!loaded) return undefined;
    return photoDataUrl(loaded.bytes, loaded.contentType);
  } catch {
    return undefined;
  }
}

export async function checkoutReportPdfBytes(
  report: CheckoutReport,
  options: CheckoutPdfOptions & { loadPhoto?: PhotoLoader } = {}
): Promise<Uint8Array> {
  installPdfPolyfills();
  const { loadPhoto: provided, ...pdfOptions } = options;
  const session = provided ? null : createPhotoSession();
  const loadPhoto: PhotoLoader =
    provided ??
    (async (stored, slot) => session!.load({ reportId: report.id, angle: slot, stored }));
  const logo = pdfOptions.logoDataUrl || (await defaultLogoDataUrl());
  const { generateCheckoutReportPDF } = await import("../pdf");
  const damageCompare = pdfOptions.damageCompare
    ? await Promise.all(
        pdfOptions.damageCompare.map(async (pair) => ({
          ...pair,
          beforeSrc: await embedStoredSrc(report.id, pair.beforeSrc, loadPhoto),
          afterSrc: await embedStoredSrc(report.id, pair.afterSrc, loadPhoto),
        }))
      )
    : undefined;
  const blob = await generateCheckoutReportPDF(await embedStoredPhotos(report, loadPhoto), {
    ...pdfOptions,
    damageCompare,
    logoDataUrl: logo,
  });
  return new Uint8Array(await blob.arrayBuffer());
}
