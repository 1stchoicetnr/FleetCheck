import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  cameraFallbackCopy,
  cameraGuideKind,
  cameraPermissionGuide,
  chromeOpenUrl,
  classifyCameraStartError,
  isAndroidUserAgent,
  isInAppBrowser,
  isIosUserAgent,
  LIVE_CAMERA_START_TIMEOUT_MS,
  LIVE_CAPTURE_NO_FRAME,
  LIVE_CAPTURE_SAVE_FAILED,
  liveCaptureProblem,
  queryCameraPermission,
  shouldShowCameraPermissionBanner,
} from "./camera-access.ts";

const ROOT = path.join(import.meta.dirname, "../..");

function source(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

test("camera permission errors are named so the driver can fix them", () => {
  assert.equal(classifyCameraStartError({ name: "NotAllowedError" }), "denied");
  assert.equal(classifyCameraStartError({ name: "PermissionDeniedError" }), "denied");
  assert.equal(classifyCameraStartError({ name: "SecurityError" }), "denied");
  assert.equal(classifyCameraStartError({ name: "NotFoundError" }), "missing");
  assert.equal(classifyCameraStartError({ name: "NotReadableError" }), "unavailable");
  assert.equal(classifyCameraStartError(new Error("nope")), "unavailable");
});

test("chat-app browsers are recognized and Chrome is not", () => {
  assert.equal(
    isInAppBrowser(
      "Mozilla/5.0 (Linux; Android 14; SM-S911U) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36"
    ),
    false
  );
  assert.equal(
    isInAppBrowser(
      "Mozilla/5.0 (Linux; Android 14; SM-S911U; wv) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36"
    ),
    true
  );
  assert.equal(isInAppBrowser("Mozilla/5.0 Slack/24.0.0"), true);
  assert.equal(
    isInAppBrowser(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
    ),
    true
  );
  assert.equal(
    isInAppBrowser(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
    ),
    false
  );
  assert.equal(isAndroidUserAgent("Mozilla/5.0 (Linux; Android 14)"), true);
});

test("Open in Chrome uses an Android intent for the current page", () => {
  const href = chromeOpenUrl("https://inspekt.example/checkout/abc?x=1");
  assert.match(href, /^intent:\/\/inspekt\.example\/checkout\/abc\?x=1#Intent;scheme=https;/);
  assert.match(href, /package=com\.android\.chrome/);
  assert.equal(chromeOpenUrl("not a url"), "not a url");
});

test("fallback copy tells the driver how to allow the camera", () => {
  const denied = cameraFallbackCopy("denied", { android: true });
  assert.match(denied.title, /blocked/i);
  assert.match(denied.body, /lock or tune icon/);
  assert.match(denied.body, /Take photo/);
  assert.equal(denied.openExternalLabel, null);

  const iphone = cameraFallbackCopy("denied", { ios: true });
  assert.match(iphone.body, /aA/);
  assert.match(iphone.body, /Website Settings/);

  const inApp = cameraFallbackCopy("denied", { inAppBrowser: true, android: true });
  assert.equal(inApp.openExternalLabel, "Open in Chrome");
  assert.match(inApp.title, /chat browser/);

  const iosApp = cameraFallbackCopy("missing", { inAppBrowser: true, android: false });
  assert.equal(iosApp.openExternalLabel, "Open in Safari");

  assert.match(cameraFallbackCopy("timeout").body, /phone camera/);
  assert.match(cameraFallbackCopy("ended").title, /stopped/i);
  assert.equal(LIVE_CAMERA_START_TIMEOUT_MS, 5000);
});

test("a live capture with no frame or no blob is a clear failure", () => {
  assert.equal(liveCaptureProblem(0, new Blob(["x"])), LIVE_CAPTURE_NO_FRAME);
  assert.equal(liveCaptureProblem(1280, null), LIVE_CAPTURE_SAVE_FAILED);
  assert.equal(liveCaptureProblem(1280, new Blob(["jpeg"])), null);
});

test("device-specific camera steps stay short and match the phone", () => {
  assert.equal(
    cameraGuideKind(
      "Mozilla/5.0 (Linux; Android 14; SM-S911U) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36"
    ),
    "android"
  );
  assert.equal(
    cameraGuideKind(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
    ),
    "ios"
  );
  assert.equal(cameraGuideKind("Mozilla/5.0 Slack/24.0.0 (Linux; Android 14)"), "in-app-android");
  assert.equal(isIosUserAgent("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)"), true);

  const android = cameraPermissionGuide("android");
  assert.equal(android.steps.length, 3);
  assert.match(android.steps[0], /lock or tune icon/);
  assert.match(android.steps[0], /App info/);
  assert.match(android.steps[1], /Camera/);
  assert.match(android.fallbackHint, /Take photo/);

  const ios = cameraPermissionGuide("ios");
  assert.equal(ios.steps.length, 3);
  assert.match(ios.steps[0], /aA/);
  assert.match(ios.steps[1], /Website Settings/);
});

test("camera permission banner shows for denied or a session block, and hides when granted", async () => {
  assert.equal(shouldShowCameraPermissionBanner("denied", false), true);
  assert.equal(shouldShowCameraPermissionBanner("granted", true), false);
  assert.equal(shouldShowCameraPermissionBanner("prompt", false), false);
  assert.equal(shouldShowCameraPermissionBanner("unsupported", true), true);
  assert.equal(shouldShowCameraPermissionBanner("unsupported", false), false);

  assert.equal(await queryCameraPermission(undefined), "unsupported");
  assert.equal(
    await queryCameraPermission({
      query: async () => {
        throw new Error("safari");
      },
    }),
    "unsupported"
  );
  assert.equal(
    await queryCameraPermission({
      query: async () => ({ state: "denied" }),
    }),
    "denied"
  );
});

test("checkout warns about camera permission before the photo step", () => {
  const layout = source("src/app/checkout/layout.tsx");
  const banner = source("src/components/camera-permission-banner.tsx");
  const fallback = source("src/components/camera-fallback-notice.tsx");
  const live = source("src/components/live-camera-frame.tsx");

  assert.match(layout, /CameraPermissionBanner/);
  assert.match(banner, /permissions\?\.query/);
  assert.match(banner, /name: "camera"/);
  assert.match(banner, /onchange|addEventListener\("change"/);
  assert.match(banner, /visibilitychange/);
  assert.match(banner, /Check again/);
  assert.match(banner, /Take photo/);
  assert.match(fallback, /cameraPermissionGuide/);
  assert.match(fallback, /Check again/);
  assert.match(live, /markCameraPermissionDenied/);
});

test("guided capture uses a label-bound camera input and keeps the library check", () => {
  const guided = source("src/components/guided-photo-capture.tsx");
  const native = source("src/components/native-camera-field.tsx");
  const live = source("src/components/live-camera-frame.tsx");
  const closeup = source("src/components/damage-closeup-panel.tsx");
  const extra = source("src/components/photo-capture.tsx");

  assert.match(guided, /NativeCameraField/);
  assert.match(guided, /isLibraryPhoto/);
  assert.match(guided, /CameraFallbackNotice/);
  assert.match(guided, /Try live camera again|retryLiveCamera/);
  assert.doesNotMatch(guided, /className="hidden"/);
  assert.doesNotMatch(guided, /cameraInputRef/);

  assert.match(native, /className="sr-only"/);
  assert.match(native, /<label/);
  assert.match(native, /capture="environment"/);
  assert.match(native, /disabled=\{disabled\}/);
  assert.doesNotMatch(native, /display:\s*none/);
  assert.doesNotMatch(native, /className="hidden"/);

  assert.match(live, /LIVE_CAMERA_START_TIMEOUT_MS/);
  assert.match(live, /Use phone camera instead/);
  assert.match(live, /addEventListener\("ended"/);
  assert.match(live, /liveCaptureProblem/);
  assert.match(live, /visibilitychange/);

  assert.match(closeup, /NativeCameraField/);
  assert.match(closeup, /isLibraryPhoto/);
  assert.doesNotMatch(closeup, /className="hidden"/);

  assert.match(extra, /NativeCameraField/);
  assert.doesNotMatch(extra, /className="hidden"/);
});
