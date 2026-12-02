import { driverUnitLabel } from "./driver-unit.ts";
import { unitKey } from "./photo-check.ts";
import type { PhotoAngle } from "./types.ts";

/** Body panels where the painted or stickered unit number usually shows. */
export const UNIT_STICKER_ANGLES: readonly PhotoAngle[] = [
  "rear",
  "front",
  "driver_doors",
  "passenger_doors",
];

/** Below this, the read is not clear enough to block the driver. */
export const UNIT_STICKER_MIN_CONFIDENCE = 0.75;

export const UNIT_STICKER_PROMPT = [
  "Look at this photo of one vehicle.",
  "Read the fleet unit number painted or stickered on the body, often on the rear, the front, or a door.",
  "unit is digits only. confidence is how sure you are, from 0 to 1.",
  "If you cannot see a unit number clearly, unit is \"\" and confidence is 0.",
  "Do not guess. Do not use the license plate. Do not use a phone number or a price.",
  'Answer JSON only: {"unit": string, "confidence": number}.',
].join(" ");

export const UNIT_STICKER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["unit", "confidence"],
  properties: {
    unit: { type: "string" },
    confidence: { type: "number" },
  },
} as const;

export function parseUnitStickerAnswer(text: string): { unit: string; confidence: number } {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return { unit: "", confidence: 0 };
  }
  const row = (raw && typeof raw === "object" ? raw : {}) as { unit?: unknown; confidence?: unknown };
  const confidence = typeof row.confidence === "number" && Number.isFinite(row.confidence)
    ? Math.min(1, Math.max(0, row.confidence))
    : 0;
  const unit = unitKey(typeof row.unit === "string" ? row.unit : "") ?? "";
  return { unit, confidence: Math.round(confidence * 100) / 100 };
}

export function unitStickerMismatchMessage(seenUnit: string, pickedUnit: string): string {
  const seen = driverUnitLabel(seenUnit);
  const picked = driverUnitLabel(pickedUnit);
  return `This looks like ${seen}, but you picked ${picked}. Switch to ${seen}, or retake the photo.`;
}

export type UnitStickerJudgment =
  | { kind: "unreadable" }
  | { kind: "match"; unit: string; confidence: number }
  | { kind: "mismatch"; unit: string; confidence: number; message: string };

/** "05", "5", and "#5" are the same unit. A weak or empty read does not block. */
export function judgeUnitSticker(
  pickedUnit: string | undefined,
  readUnit: string | undefined,
  confidence: number
): UnitStickerJudgment {
  const seen = unitKey(readUnit);
  const expected = unitKey(pickedUnit);
  if (!seen || !expected || !Number.isFinite(confidence) || confidence < UNIT_STICKER_MIN_CONFIDENCE) {
    return { kind: "unreadable" };
  }
  if (seen === expected) return { kind: "match", unit: seen, confidence };
  return { kind: "mismatch", unit: seen, confidence, message: unitStickerMismatchMessage(seen, pickedUnit ?? "") };
}

export function isUnitStickerAngle(angle: string): boolean {
  return (UNIT_STICKER_ANGLES as readonly string[]).includes(angle);
}
