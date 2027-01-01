import assert from "node:assert/strict";
import test from "node:test";
import { needsSharpPhoto, photoQualityIssue } from "./photo-quality.ts";
import { isGenericDriverName } from "./driver-name.ts";

function fill(width: number, height: number, paint: (x: number, y: number) => [number, number, number]) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = paint(x, y);
      const offset = (y * width + x) * 4;
      pixels[offset] = r;
      pixels[offset + 1] = g;
      pixels[offset + 2] = b;
      pixels[offset + 3] = 255;
    }
  }
  return pixels;
}

test("a flat photo is blank and a washed-out photo is glare", () => {
  const blur = fill(16, 16, () => [120, 120, 120]);
  assert.equal(photoQualityIssue(blur, 16, 16), "blank");
  const glare = fill(16, 16, (x) => (x < 2 ? [0, 0, 0] : [255, 255, 255]));
  assert.equal(photoQualityIssue(glare, 16, 16), "glare");
  const sharp = fill(16, 16, (x, y) => ((x + y) % 2 === 0 ? [0, 0, 0] : [40, 40, 40]));
  assert.equal(photoQualityIssue(sharp, 16, 16), null);
});

test("no photo slot nags on glare, and generic driver names are blocked", () => {
  assert.equal(needsSharpPhoto("odometer_fuel"), false);
  assert.equal(needsSharpPhoto("registration"), false);
  assert.equal(needsSharpPhoto("insurance"), false);
  assert.equal(needsSharpPhoto("windshield"), false);
  assert.equal(isGenericDriverName("Driver"), true);
  assert.equal(isGenericDriverName(" driver 2 "), true);
  assert.equal(isGenericDriverName("Ada Lovelace"), false);
});

test("odometer photos skip glare and keep other slots on the old dark and blur limits", () => {
  const glare = fill(16, 16, (x) => (x < 2 ? [0, 0, 0] : [255, 255, 255]));
  assert.equal(photoQualityIssue(glare, 16, 16), "glare");
  assert.equal(photoQualityIssue(glare, 16, 16, "odometer_fuel"), null);
  assert.equal(photoQualityIssue(glare, 16, 16, "front"), "glare");

  const moderateDark = fill(16, 16, (x, y) =>
    (x + y) % 2 === 0 ? [2, 2, 2] : [28, 28, 28]
  );
  assert.equal(photoQualityIssue(moderateDark, 16, 16), "dark");
  assert.equal(photoQualityIssue(moderateDark, 16, 16, "front"), "dark");
  assert.equal(photoQualityIssue(moderateDark, 16, 16, "odometer_fuel"), null);

  const pitchBlack = fill(16, 16, (x) => (x < 2 ? [40, 40, 40] : [0, 0, 0]));
  assert.equal(photoQualityIssue(pitchBlack, 16, 16, "odometer_fuel"), "dark");

  const blank = fill(16, 16, () => [120, 120, 120]);
  assert.equal(photoQualityIssue(blank, 16, 16, "odometer_fuel"), "blank");

  const mildBlur = fill(16, 16, (x, y) => {
    const v = 60 + x * 5 + ((x + y) % 2 === 0 ? 1 : -1);
    return [v, v, v];
  });
  assert.equal(photoQualityIssue(mildBlur, 16, 16), "blur");
  assert.equal(photoQualityIssue(mildBlur, 16, 16, "front"), "blur");
  assert.equal(photoQualityIssue(mildBlur, 16, 16, "odometer_fuel"), null);

  const severeBlur = fill(16, 16, (x) => {
    const v = 60 + x * 5;
    return [v, v, v];
  });
  assert.equal(photoQualityIssue(severeBlur, 16, 16, "odometer_fuel"), "blur");
});

import { cleanOwnName } from "./driver-name.ts";
test("cleanOwnName refuses placeholders and keeps real names", () => {
  assert.equal(cleanOwnName("Driver"), null);
  assert.equal(cleanOwnName("  driver 2 "), null);
  assert.equal(cleanOwnName(""), null);
  assert.equal(cleanOwnName("K"), null);
  assert.equal(cleanOwnName("  Ken   Smith "), "Ken Smith");
});
