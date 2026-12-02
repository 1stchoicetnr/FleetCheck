/** What the phone learned while the check was filled in. Stored on the inspection form. */

export interface ActorStamp {
  by: string;
  byUserId?: string;
  at: string;
}

export interface UnitStickerNote {
  /** Normalized digits, so 05 and #5 are both "5". */
  unit: string;
  confidence: number;
  angle?: string;
  at: string;
  costUsd?: number;
}

export interface CaptureNote {
  unitSticker?: UnitStickerNote;
  /** Tapped "This is the right unit" after the photo showed a different number. */
  unitOverride?: ActorStamp;
  /** Tapped "Yes, this mileage is right" after a far odometer warning. */
  mileageOverride?: ActorStamp;
}

export interface BaselineSource {
  reviewedAt?: string | null;
  captureNote?: CaptureNote | null;
  inspectionForm?: { captureNote?: CaptureNote | null } | null;
}

function stamp(value: unknown): ActorStamp | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as { by?: unknown; byUserId?: unknown; at?: unknown };
  const by = typeof row.by === "string" ? row.by.trim().slice(0, 80) : "";
  const at = typeof row.at === "string" ? row.at.trim() : "";
  if (!by || !at || Number.isNaN(Date.parse(at))) return undefined;
  const byUserId = typeof row.byUserId === "string" ? row.byUserId.trim().slice(0, 80) : "";
  return { by, at, ...(byUserId ? { byUserId } : {}) };
}

export function cleanCaptureNote(value: unknown): CaptureNote | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as { unitSticker?: unknown; unitOverride?: unknown; mileageOverride?: unknown };
  const stickerRaw = row.unitSticker && typeof row.unitSticker === "object" ? (row.unitSticker as Record<string, unknown>) : null;
  const unit = typeof stickerRaw?.unit === "string" ? stickerRaw.unit.replace(/\D/g, "").replace(/^0+(?=\d)/, "") : "";
  const confidence = typeof stickerRaw?.confidence === "number" ? stickerRaw.confidence : NaN;
  const at = typeof stickerRaw?.at === "string" ? stickerRaw.at : "";
  const unitSticker =
    unit && unit.length <= 3 && Number.isFinite(confidence) && !Number.isNaN(Date.parse(at))
      ? {
          unit,
          confidence: Math.round(Math.min(1, Math.max(0, confidence)) * 100) / 100,
          ...(typeof stickerRaw?.angle === "string" ? { angle: stickerRaw.angle.slice(0, 40) } : {}),
          at,
          ...(typeof stickerRaw?.costUsd === "number" && stickerRaw.costUsd >= 0
            ? { costUsd: stickerRaw.costUsd }
            : {}),
        }
      : undefined;
  const unitOverride = stamp(row.unitOverride);
  const mileageOverride = stamp(row.mileageOverride);
  if (!unitSticker && !unitOverride && !mileageOverride) return undefined;
  return {
    ...(unitSticker ? { unitSticker } : {}),
    ...(unitOverride ? { unitOverride } : {}),
    ...(mileageOverride ? { mileageOverride } : {}),
  };
}

export function captureNoteOf(item: BaselineSource | null | undefined): CaptureNote | undefined {
  return cleanCaptureNote(item?.captureNote ?? item?.inspectionForm?.captureNote);
}

/**
 * An explicit mileage or unit override stays out of photo baselines until
 * Office reviews the check. A review sets reviewedAt and lifts the hold.
 */
export function baselineHeld(item: BaselineSource | null | undefined): boolean {
  if (!item || item.reviewedAt) return false;
  const note = captureNoteOf(item);
  return Boolean(note?.unitOverride || note?.mileageOverride);
}

/** Photo showed a different unit and someone kept this unit anyway. Damage waits for review. */
export function wrongUnitHold(item: BaselineSource | null | undefined): boolean {
  if (!item || item.reviewedAt) return false;
  return Boolean(captureNoteOf(item)?.unitOverride);
}
