import { callCostUsd, PHOTO_CHECK_MODEL, underCap, type PhotoCheckSettings } from "./photo-check.ts";
import { GATEWAY_URL, type FetchLike } from "./photo-check-core.ts";
import { UNIT_STICKER_PROMPT, UNIT_STICKER_SCHEMA, parseUnitStickerAnswer } from "./unit-sticker.ts";

const READ_TIMEOUT_MS = 12_000;

export type UnitStickerRead =
  | { skipped: "off" | "cap" | "unavailable" | "failed" }
  | { unit: string; confidence: number; costUsd: number };

/**
 * One small vision call for the number painted on the vehicle.
 * Off, over the monthly cap, or any failure returns skipped and must not block the driver.
 */
export async function readUnitSticker(input: {
  settings: PhotoCheckSettings;
  spentUsd: number;
  token?: string;
  imageDataUrl: string;
  fetch: FetchLike;
}): Promise<UnitStickerRead> {
  if (!input.settings.enabled) return { skipped: "off" };
  if (!underCap(input.spentUsd, input.settings)) return { skipped: "cap" };
  if (!input.token) return { skipped: "unavailable" };
  if (!input.imageDataUrl.startsWith("data:image/")) return { skipped: "failed" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
  try {
    const res = await input.fetch(GATEWAY_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${input.token}`, "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model: PHOTO_CHECK_MODEL,
        stream: false,
        temperature: 0,
        max_tokens: 80,
        reasoning: { effort: "none" },
        response_format: {
          type: "json_schema",
          json_schema: { name: "unit_sticker", strict: true, schema: UNIT_STICKER_SCHEMA },
        },
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: UNIT_STICKER_PROMPT },
              { type: "image_url", image_url: { url: input.imageDataUrl } },
            ],
          },
        ],
      }),
    });
    if (!res.ok) return { skipped: "failed" };
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }>; usage?: unknown };
    const parsed = parseUnitStickerAnswer(data.choices?.[0]?.message?.content ?? "");
    return { unit: parsed.unit, confidence: parsed.confidence, costUsd: callCostUsd(data.usage) };
  } catch {
    return { skipped: "failed" };
  } finally {
    clearTimeout(timer);
  }
}
