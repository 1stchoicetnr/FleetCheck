"use client";

import { useEffect, useState } from "react";
import {
  cameraFallbackCopy,
  chromeOpenUrl,
  isAndroidUserAgent,
  isInAppBrowser,
  type CameraStartFailure,
} from "@/lib/camera-access";

export function CameraFallbackNotice({
  reason,
  onRetry,
}: {
  reason: CameraStartFailure;
  onRetry: () => void;
}) {
  const [inAppBrowser, setInAppBrowser] = useState(false);
  const [android, setAndroid] = useState(false);
  const [pageUrl, setPageUrl] = useState("");

  useEffect(() => {
    const ua = navigator.userAgent;
    setInAppBrowser(isInAppBrowser(ua));
    setAndroid(isAndroidUserAgent(ua));
    setPageUrl(window.location.href);
  }, []);

  const copy = cameraFallbackCopy(reason, { inAppBrowser, android });
  const openHref =
    copy.openExternalLabel === "Open in Chrome" && pageUrl
      ? chromeOpenUrl(pageUrl)
      : pageUrl;

  return (
    <div
      className="camera-fallback-notice space-y-2 rounded-xl border border-amber-700/50 bg-amber-950/30 p-3"
      data-testid="camera-fallback-notice"
    >
      <p className="text-sm font-bold text-amber-100">{copy.title}</p>
      <p className="text-sm leading-relaxed text-amber-50/90">{copy.body}</p>
      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={onRetry}
          className="w-full min-h-[44px] rounded-xl border border-amber-300/70 bg-amber-300 px-3 py-2 text-sm font-bold text-amber-950"
        >
          Try live camera again
        </button>
        {copy.openExternalLabel && openHref && (
          <a
            href={openHref}
            className="flex min-h-[44px] items-center justify-center rounded-xl border border-amber-200/60 px-3 py-2 text-sm font-bold text-amber-100"
          >
            {copy.openExternalLabel}
          </a>
        )}
      </div>
    </div>
  );
}
