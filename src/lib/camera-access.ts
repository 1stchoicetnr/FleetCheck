/** How long the live preview may take to start before the phone-camera fallback. */
export const LIVE_CAMERA_START_TIMEOUT_MS = 5000;

export type CameraStartFailure =
  | "denied"
  | "unavailable"
  | "timeout"
  | "ended"
  | "missing"
  | "manual";

export const LIVE_CAPTURE_NO_FRAME =
  "The live camera did not produce a photo. Try again, or use the phone camera.";

export const LIVE_CAPTURE_SAVE_FAILED =
  "Could not save that live photo. Try again, or use the phone camera.";

const DENIED_NAMES = new Set([
  "NotAllowedError",
  "PermissionDeniedError",
  "SecurityError",
]);

const MISSING_NAMES = new Set(["NotFoundError", "DevicesNotFoundError"]);

/** Classify a getUserMedia / play() failure so the driver sees a useful next step. */
export function classifyCameraStartError(error: unknown): CameraStartFailure {
  const name =
    error && typeof error === "object" && "name" in error
      ? String((error as { name?: unknown }).name ?? "")
      : "";
  if (DENIED_NAMES.has(name)) return "denied";
  if (MISSING_NAMES.has(name)) return "missing";
  return "unavailable";
}

/**
 * In-app browsers (chat apps, social apps, Android WebView) often block the
 * camera even after the driver taps Allow. Chrome and Safari do not.
 */
export function isInAppBrowser(userAgent: string): boolean {
  const ua = userAgent || "";
  if (
    /FBAN|FBAV|FB_IAB|Instagram|Line\/|WhatsApp|Slack|Twitter|LinkedInApp|Snapchat|Pinterest|MicroMessenger|GSA\/|; wv\)/i.test(
      ua
    )
  ) {
    return true;
  }
  // iOS in-app browsers keep AppleWebKit but drop Safari from the UA.
  if (/iPhone|iPad|iPod/i.test(ua) && /AppleWebKit/i.test(ua) && !/Safari/i.test(ua)) {
    return true;
  }
  return false;
}

export function isAndroidUserAgent(userAgent: string): boolean {
  return /Android/i.test(userAgent || "");
}

/** Open this page in Chrome from an Android in-app browser. */
export function chromeOpenUrl(pageUrl: string): string {
  try {
    const url = new URL(pageUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return pageUrl;
    const path = `${url.host}${url.pathname}${url.search}${url.hash}`;
    const scheme = url.protocol.replace(":", "");
    return `intent://${path}#Intent;scheme=${scheme};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(pageUrl)};end`;
  } catch {
    return pageUrl;
  }
}

export function cameraFallbackCopy(
  reason: CameraStartFailure,
  options: { inAppBrowser?: boolean; android?: boolean } = {}
): { title: string; body: string; openExternalLabel: string | null } {
  const inApp = Boolean(options.inAppBrowser);
  const android = Boolean(options.android);
  const openExternalLabel = inApp ? (android ? "Open in Chrome" : "Open in Safari") : null;

  if (reason === "manual") {
    return {
      title: "Use the phone camera",
      body: "Match the example, then take the photo with your phone camera.",
      openExternalLabel: null,
    };
  }

  if (reason === "denied") {
    return {
      title: "Camera permission is off",
      body: inApp
        ? "The live camera couldn't start because this chat browser blocked the camera. Allow Camera in Chrome or Safari settings, or open this page in the phone browser, then try again."
        : "The live camera couldn't start because camera permission was blocked. Allow Camera for this site in Chrome or Safari settings, then tap Try live camera again.",
      openExternalLabel,
    };
  }

  if (reason === "timeout") {
    return {
      title: "Live camera took too long",
      body: inApp
        ? "The live camera did not start in time. Open this page in Chrome or Safari, allow Camera, then try again. You can also take the photo with the phone camera."
        : "The live camera did not start in time. Tap Try live camera again, or take the photo with the phone camera.",
      openExternalLabel,
    };
  }

  if (reason === "ended") {
    return {
      title: "Live camera stopped",
      body: "The live camera stopped, often after the screen locked or the app switched. Tap Try live camera again, or take the photo with the phone camera.",
      openExternalLabel,
    };
  }

  if (reason === "missing") {
    return {
      title: "Live camera is not available",
      body: inApp
        ? "This chat browser can't open the live camera. Open this page in Chrome or Safari, or take the photo with the phone camera."
        : "This browser can't open the live camera. Take the photo with the phone camera, or open Inspekt in Chrome or Safari.",
      openExternalLabel,
    };
  }

  return {
    title: "Live camera couldn't start",
    body: inApp
      ? "The live camera couldn't start in this chat browser. Open this page in Chrome or Safari, allow Camera, then try again. You can also take the photo with the phone camera."
      : "The live camera couldn't start on this phone. Allow Camera in Chrome or Safari settings if it is blocked, then tap Try live camera again. You can also take the photo with the phone camera.",
    openExternalLabel,
  };
}

/** A live frame with no pixels cannot be saved. */
export function liveCaptureProblem(videoWidth: number, blob: Blob | null): string | null {
  if (!videoWidth) return LIVE_CAPTURE_NO_FRAME;
  if (!blob) return LIVE_CAPTURE_SAVE_FAILED;
  return null;
}
