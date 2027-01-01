"use client";

import { useCallback, useEffect, useState } from "react";
import {
  cameraGuideKind,
  cameraPermissionDeniedThisSession,
  cameraPermissionGuide,
  clearCameraPermissionDenied,
  isStandaloneDisplay,
  markCameraPermissionDenied,
  probeCameraAccess,
  queryCameraPermission,
  shouldShowCameraPermissionBanner,
  type CameraGuideKind,
  type CameraPermissionQueryResult,
} from "@/lib/camera-access";

export function CameraPermissionBanner() {
  const [permission, setPermission] = useState<CameraPermissionQueryResult | null>(null);
  const [sessionDenied, setSessionDenied] = useState(false);
  const [kind, setKind] = useState<CameraGuideKind>("generic");
  const [checking, setChecking] = useState(false);
  const [retryNote, setRetryNote] = useState("");

  const refresh = useCallback(async () => {
    const next = await queryCameraPermission();
    setPermission(next);
    if (next === "granted") {
      clearCameraPermissionDenied();
      setSessionDenied(false);
      setRetryNote("");
      return;
    }
    setSessionDenied(cameraPermissionDeniedThisSession());
  }, []);

  useEffect(() => {
    const ua = navigator.userAgent;
    const standalone = isStandaloneDisplay(
      window,
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
    );
    setKind(cameraGuideKind(ua, { standalone }));
    setSessionDenied(cameraPermissionDeniedThisSession());
    void refresh();

    let permissionStatus: PermissionStatus | null = null;
    const onPermissionChange = () => {
      void refresh();
    };
    const onReturn = () => {
      if (document.visibilityState === "hidden") return;
      void refresh();
    };

    void (async () => {
      try {
        if (!navigator.permissions?.query) return;
        permissionStatus = await navigator.permissions.query({
          name: "camera" as PermissionName,
        });
        permissionStatus.addEventListener("change", onPermissionChange);
      } catch {
        /* Safari and some in-app browsers do not support camera permission queries. */
      }
    })();

    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      permissionStatus?.removeEventListener("change", onPermissionChange);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [refresh]);

  const retryCamera = async () => {
    setChecking(true);
    setRetryNote("");
    try {
      const next = await queryCameraPermission();
      setPermission(next);
      if (next === "granted") {
        clearCameraPermissionDenied();
        setSessionDenied(false);
        return;
      }
      const probed = await probeCameraAccess();
      if (probed === "granted") {
        clearCameraPermissionDenied();
        setSessionDenied(false);
        setPermission("granted");
        return;
      }
      if (probed === "denied") {
        markCameraPermissionDenied();
        setSessionDenied(true);
        setPermission("denied");
        setRetryNote("Camera is still blocked. Follow the steps, then tap Check again.");
        return;
      }
      setRetryNote("Could not open the camera yet. Follow the steps, or use Take photo later.");
    } finally {
      setChecking(false);
    }
  };

  if (!shouldShowCameraPermissionBanner(permission, sessionDenied)) return null;

  const guide = cameraPermissionGuide(kind);

  return (
    <div
      role="alert"
      data-testid="camera-permission-banner"
      className="rounded-xl border-2 border-amber-500 bg-amber-50 px-3 py-3 text-amber-950 shadow-sm"
    >
      <p className="text-sm font-bold leading-snug">{guide.title}</p>
      <ol className="mt-2 list-decimal space-y-1 pl-4 text-sm leading-snug">
        {guide.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="mt-2 text-xs leading-snug text-amber-900">{guide.fallbackHint}</p>
      {retryNote ? <p className="mt-2 text-xs font-semibold text-amber-950">{retryNote}</p> : null}
      <button
        type="button"
        onClick={() => void retryCamera()}
        disabled={checking}
        className="mt-3 flex min-h-[44px] w-full items-center justify-center rounded-xl bg-amber-500 px-3 py-2 text-sm font-bold text-amber-950 disabled:opacity-60"
      >
        {checking ? "Checking camera…" : "Check again"}
      </button>
    </div>
  );
}
