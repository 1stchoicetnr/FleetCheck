import assert from "node:assert/strict";
import test from "node:test";
import { baselineHeld, wrongUnitHold } from "./capture-note.ts";
import { PHOTO_CHECK_MODEL } from "./photo-check.ts";
import { GATEWAY_URL, type FetchLike } from "./photo-check-core.ts";
import {
  judgeUnitSticker,
  parseUnitStickerAnswer,
  unitStickerMismatchMessage,
} from "./unit-sticker.ts";
import { readUnitSticker } from "./unit-sticker-read.ts";

const settings = { enabled: true, monthlyCapUsd: 10 };

test("05, 5, and #5 are the same unit, and a clear mismatch is named", () => {
  assert.equal(judgeUnitSticker("#9", "09", 0.9).kind, "match");
  assert.equal(judgeUnitSticker("05", "5", 0.8).kind, "match");
  const wrong = judgeUnitSticker("#9", "05", 0.91);
  assert.equal(wrong.kind, "mismatch");
  if (wrong.kind === "mismatch") {
    assert.equal(wrong.unit, "5");
    assert.equal(
      wrong.message,
      "This looks like Unit #5, but you picked Unit #9. Switch to Unit #5, or retake the photo."
    );
    assert.equal(wrong.message, unitStickerMismatchMessage("05", "#9"));
  }
  assert.equal(judgeUnitSticker("#9", "05", 0.4).kind, "unreadable");
  assert.equal(judgeUnitSticker("#9", "", 0.99).kind, "unreadable");
  assert.equal(judgeUnitSticker("CXB9373", "9", 0.99).kind, "unreadable");
  assert.deepEqual(parseUnitStickerAnswer('{"unit":"05","confidence":0.82}'), { unit: "5", confidence: 0.82 });
  assert.deepEqual(parseUnitStickerAnswer("not json"), { unit: "", confidence: 0 });
});

test("a unit-number read is one small call, and off, cap, or failure does not block", async () => {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push(url);
    const body = JSON.parse(init.body) as { model: string; max_tokens: number; messages: Array<{ content: unknown[] }> };
    assert.equal(body.model, PHOTO_CHECK_MODEL);
    assert.equal(body.max_tokens, 80);
    assert.equal(body.messages[0].content.length, 2);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '{"unit":"5","confidence":0.9}' } }],
        usage: { cost: 0.0004 },
      }),
      text: async () => "",
    };
  };
  const read = await readUnitSticker({
    settings,
    spentUsd: 0,
    token: "test-token",
    imageDataUrl: "data:image/jpeg;base64,abc",
    fetch: fetchImpl,
  });
  assert.deepEqual(read, { unit: "5", confidence: 0.9, costUsd: 0.0004 });
  assert.equal(calls[0], GATEWAY_URL);
  assert.deepEqual(await readUnitSticker({ ...{ settings: { enabled: false, monthlyCapUsd: 10 }, spentUsd: 0, token: "t", imageDataUrl: "data:image/jpeg;base64,a", fetch: fetchImpl } }), { skipped: "off" });
  assert.deepEqual(
    await readUnitSticker({ settings, spentUsd: 10, token: "t", imageDataUrl: "data:image/jpeg;base64,a", fetch: fetchImpl }),
    { skipped: "cap" }
  );
  assert.deepEqual(
    await readUnitSticker({ settings, spentUsd: 0, token: undefined, imageDataUrl: "data:image/jpeg;base64,a", fetch: fetchImpl }),
    { skipped: "unavailable" }
  );
  const failed: FetchLike = async () => {
    throw new Error("down");
  };
  assert.deepEqual(
    await readUnitSticker({ settings, spentUsd: 0, token: "t", imageDataUrl: "data:image/jpeg;base64,a", fetch: failed }),
    { skipped: "failed" }
  );
});

test("an override stays out of baselines until office reviews, and a unit override holds damage", () => {
  const held = {
    inspectionForm: {
      captureNote: {
        unitSticker: { unit: "5", confidence: 0.9, at: "2026-12-02T16:00:00Z" },
        unitOverride: { by: "Ken Taylor", at: "2026-12-02T16:01:00Z" },
      },
    },
  };
  assert.equal(baselineHeld(held), true);
  assert.equal(wrongUnitHold(held), true);
  assert.equal(baselineHeld({ ...held, reviewedAt: "2026-12-02T18:00:00Z" }), false);
  assert.equal(wrongUnitHold({ ...held, reviewedAt: "2026-12-02T18:00:00Z" }), false);
  const mileage = {
    captureNote: { mileageOverride: { by: "Ashley", at: "2026-12-02T16:00:00Z" } },
  };
  assert.equal(baselineHeld(mileage), true);
  assert.equal(wrongUnitHold(mileage), false);
  assert.equal(baselineHeld({}), false);
});
