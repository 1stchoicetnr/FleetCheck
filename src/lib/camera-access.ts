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

export function isIosUserAgent(userAgent: string): boolean {
  return /iPhone|iPad|iPod/i.test(userAgent || "");
}

/** Home-screen / installed PWA, including iOS Safari standalone. */
export function isStandaloneDisplay(
  media?: { matchMedia?: (query: string) => { matches: boolean } } | null,
  navigatorStandalone?: boolean
): boolean {
  if (navigatorStandalone) return true;
  try {
    return Boolean(media?.matchMedia?.("(display-mode: standalone)")?.matches);
  } catch {
    return false;
  }
}

export type CameraGuideKind =
  | "android"
  | "ios"
  | "in-app-android"
  | "in-app-ios"
  | "generic";

export function cameraGuideKind(
  userAgent: string,
  options: { standalone?: boolean } = {}
): CameraGuideKind {
  const ua = userAgent || "";
  const inApp = isInAppBrowser(ua);
  const android = isAndroidUserAgent(ua);
  const ios = isIosUserAgent(ua);
  if (inApp && android) return "in-app-android";
  if (inApp && ios) return "in-app-ios";
  if (android) return "android";
  if (ios) return "ios";
  if (options.standalone) return "android";
  return "generic";
}

export type CameraPermissionGuide = {
  title: string;
  steps: [string, string, string];
  fallbackHint: string;
};

const TAKE_PHOTO_FALLBACK =
  "If live camera stays blocked, tap Take photo and use the phone camera.";

/** Compact, device-specific steps for turning Camera back on. */
export function cameraPermissionGuide(kind: CameraGuideKind): CameraPermissionGuide {
  switch (kind) {
    case "android":
      return {
        title: "Camera is blocked",
        steps: [
          "Tap the lock or tune icon by the address bar. In the home-screen app, press and hold Inspekt → App info → Permissions.",
          "Tap Permissions → Camera → Allow.",
          "Come back here and tap Check again.",
        ],
        fallbackHint: TAKE_PHOTO_FALLBACK,
      };
    case "ios":
      return {
        title: "Camera is blocked",
        steps: [
          "Tap aA (or the settings icon) in the address bar.",
          "Tap Website Settings → Camera → Allow. Or open iPhone Settings → Safari → Camera → Allow.",
          "Come back here and tap Check again.",
        ],
        fallbackHint: TAKE_PHOTO_FALLBACK,
      };
    case "in-app-android":
      return {
        title: "Camera is blocked in this chat browser",
        steps: [
          "Open this page in Chrome.",
          "Tap the lock icon → Permissions → Camera → Allow.",
          "Come back and tap Check again.",
        ],
        fallbackHint: TAKE_PHOTO_FALLBACK,
      };
    case "in-app-ios":
      return {
        title: "Camera is blocked in this chat browser",
        steps: [
          "Open this page in Safari.",
          "Tap aA → Website Settings → Camera → Allow.",
          "Come back and tap Check again.",
        ],
        fallbackHint: TAKE_PHOTO_FALLBACK,
      };
    case "generic":
      return {
        title: "Camera is blocked",
        steps: [
          "Open this site's settings in the browser.",
          "Set Camera to Allow.",
          "Come back here and tap Check again.",
        ],
        fallbackHint: TAKE_PHOTO_FALLBACK,
      };
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

export const CAMERA_DENIED_SESSION_KEY = "inspekt.cameraDenied";

function sessionStore(): Storage | null {
  try {
    if (typeof sessionStorage === "undefined") return null;
    return sessionStorage;
  } catch {
    return null;
  }
}

export function markCameraPermissionDenied(): void {
  try {
    sessionStore()?.setItem(CAMERA_DENIED_SESSION_KEY, "1");
  } catch {
    /* private mode can block storage */
  }
}

export function cameraPermissionDeniedThisSession(): boolean {
  try {
    return sessionStore()?.getItem(CAMERA_DENIED_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

export function clearCameraPermissionDenied(): void {
  try {
    sessionStore()?.removeItem(CAMERA_DENIED_SESSION_KEY);
  } catch {
    /* private mode can block storage */
  }
}

export type CameraPermissionQueryResult = PermissionState | "unsupported";

/** Safari and some in-app browsers throw or omit camera permission queries. */
export async function queryCameraPermission(
  permissions:
    | {
        query?: (descriptor: { name: PermissionName }) => Promise<{ state: PermissionState }>;
      }
    | undefined = typeof navigator !== "undefined" ? navigator.permissions : undefined
): Promise<CameraPermissionQueryResult> {
  try {
    if (!permissions?.query) return "unsupported";
    const status = await permissions.query({ name: "camera" as PermissionName });
    if (status.state === "granted" || status.state === "denied" || status.state === "prompt") {
      return status.state;
    }
    return "unsupported";
  } catch {
    return "unsupported";
  }
}

export function shouldShowCameraPermissionBanner(
  permission: CameraPermissionQueryResult | null,
  sessionDenied: boolean
): boolean {
  if (permission === "granted") return false;
  if (permission === "denied") return true;
  return sessionDenied;
}

/** Ask for the camera, then stop the tracks so the preview does not stay open. */
export async function probeCameraAccess(
  getUserMedia:
    | ((constraints: MediaStreamConstraints) => Promise<MediaStream>)
    | undefined = typeof navigator !== "undefined"
    ? navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices)
    : undefined
): Promise<"granted" | "denied" | "unavailable"> {
  if (!getUserMedia) return "unavailable";
  try {
    const stream = await getUserMedia({ audio: false, video: true });
    stream.getTracks().forEach((track) => track.stop());
    return "granted";
  } catch (error) {
    return classifyCameraStartError(error) === "denied" ? "denied" : "unavailable";
  }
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
  options: { inAppBrowser?: boolean; android?: boolean; ios?: boolean } = {}
): { title: string; body: string; openExternalLabel: string | null } {
  const inApp = Boolean(options.inAppBrowser);
  const android = Boolean(options.android);
  const ios = Boolean(options.ios);
  const openExternalLabel = inApp ? (android ? "Open in Chrome" : "Open in Safari") : null;
  const guideKind: CameraGuideKind = inApp
    ? android
      ? "in-app-android"
      : "in-app-ios"
    : android
      ? "android"
      : ios
        ? "ios"
        : "generic";

  if (reason === "manual") {
    return {
      title: "Use the phone camera",
      body: "Match the example, then take the photo with your phone camera.",
      openExternalLabel: null,
    };
  }

  if (reason === "denied") {
    const guide = cameraPermissionGuide(guideKind);
    return {
      title: guide.title,
      body: `${guide.steps.join(" ")} ${guide.fallbackHint}`,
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
