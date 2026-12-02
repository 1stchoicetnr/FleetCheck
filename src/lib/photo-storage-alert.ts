import { getCache } from "@vercel/functions";
import { postAshleySlackDm } from "./ashley-slack";
import type { CheckoutFetch } from "./checkout-slack";

/** One DM per incident. A failed send can try again after the short pending window. */
export const PHOTO_STORAGE_ALERT_COOLDOWN_MS = 3 * 60 * 60 * 1000;
export const PHOTO_STORAGE_ALERT_PENDING_MS = 5 * 60 * 1000;
export const PHOTO_STORAGE_ALERT_KEY = "photo-storage-down";

export type PhotoStorageAlertMark = { at: number; sent: boolean };

export function photoStorageAlertText(reason: string): string {
  const short = reason.replace(/\s+/g, " ").trim().slice(0, 160) || "unavailable";
  return `Inspekt photo storage is failing (Vercel Blob says: ${short}). Drivers' checks are saved on their phones and will resend.`;
}

export function photoStorageAlertBlocked(mark: PhotoStorageAlertMark | undefined, now: number): boolean {
  if (!mark || !Number.isFinite(mark.at)) return false;
  const windowMs = mark.sent ? PHOTO_STORAGE_ALERT_COOLDOWN_MS : PHOTO_STORAGE_ALERT_PENDING_MS;
  return now - mark.at < windowMs;
}

export async function deliverPhotoStorageAlert(input: {
  reason: string;
  now: number;
  read: () => Promise<PhotoStorageAlertMark | undefined>;
  write: (mark: PhotoStorageAlertMark) => Promise<void>;
  send: (text: string) => Promise<void>;
}): Promise<"sent" | "skipped"> {
  const mark = await input.read();
  if (photoStorageAlertBlocked(mark, input.now)) return "skipped";
  await input.write({ at: input.now, sent: false });
  await input.send(photoStorageAlertText(input.reason));
  await input.write({ at: input.now, sent: true });
  return "sent";
}

function isMark(value: unknown): value is PhotoStorageAlertMark {
  if (!value || typeof value !== "object") return false;
  const bag = value as { at?: unknown; sent?: unknown };
  return typeof bag.at === "number" && typeof bag.sent === "boolean";
}

async function runtimeMarkStore(): Promise<{
  read: () => Promise<PhotoStorageAlertMark | undefined>;
  write: (mark: PhotoStorageAlertMark) => Promise<void>;
}> {
  let memory: PhotoStorageAlertMark | undefined;
  let broken = false;
  const cache = () => {
    try {
      return getCache({ namespace: "inspekt-photo-storage" });
    } catch {
      broken = true;
      return null;
    }
  };
  return {
    async read() {
      if (!broken) {
        try {
          const hit = await cache()?.get(PHOTO_STORAGE_ALERT_KEY);
          if (isMark(hit)) return hit;
          return undefined;
        } catch {
          broken = true;
        }
      }
      return memory;
    },
    async write(mark) {
      memory = mark;
      if (broken) return;
      try {
        const ttl = Math.ceil(
          (mark.sent ? PHOTO_STORAGE_ALERT_COOLDOWN_MS : PHOTO_STORAGE_ALERT_PENDING_MS) / 1000
        );
        await cache()?.set(PHOTO_STORAGE_ALERT_KEY, mark, {
          ttl,
          name: "photo-storage-down",
        });
      } catch {
        broken = true;
      }
    },
  };
}

/** One DM to Ashley. Callers pass read/write in tests; production uses the runtime cache. */
export async function notifyPhotoStorageDown(
  reason: string,
  options?: {
    now?: number;
    token?: string | null;
    webhookUrl?: string | null;
    fetchImpl?: CheckoutFetch;
    read?: () => Promise<PhotoStorageAlertMark | undefined>;
    write?: (mark: PhotoStorageAlertMark) => Promise<void>;
    send?: (text: string) => Promise<void>;
  }
): Promise<"sent" | "skipped"> {
  const injected = options?.read && options.write ? { read: options.read, write: options.write } : null;
  const store = injected ?? (await runtimeMarkStore());
  const send =
    options?.send ??
    (async (text: string) => {
      const result = await postAshleySlackDm(text, {
        token: options?.token ?? process.env.SLACK_BOT_TOKEN,
        webhookUrl: options?.webhookUrl ?? process.env.SLACK_WEBHOOK_FEEDBACK,
        fetchImpl: options?.fetchImpl,
      });
      if (result === "skipped") throw new Error("slack skipped");
    });
  return deliverPhotoStorageAlert({
    reason,
    now: options?.now ?? Date.now(),
    read: store.read,
    write: store.write,
    send,
  });
}
