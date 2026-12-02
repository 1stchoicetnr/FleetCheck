import sharp from "sharp";
import type { StoredPhotoBytes } from "./server/photo-store";

/** Shrink a photo for a grid. A failure, or a photo already small enough, returns the original. */
export async function resizePhotoBytes(photo: StoredPhotoBytes, width: number): Promise<StoredPhotoBytes> {
  try {
    const meta = await sharp(photo.bytes, { failOn: "none" }).rotate().metadata();
    if (!meta.width || meta.width <= width) return photo;
    const out = await sharp(photo.bytes, { failOn: "none" })
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .jpeg({ quality: 72 })
      .toBuffer();
    return { bytes: new Uint8Array(out), contentType: "image/jpeg" };
  } catch {
    return photo;
  }
}
