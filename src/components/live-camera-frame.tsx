"use client";

import { useEffect, useRef, useState } from "react";
import { Camera } from "lucide-react";
import { framingForAngle } from "@/lib/photo-guides";
import type { PhotoAngle } from "@/lib/types";
import { FramingOutline } from "./framing-outline";
import { primaryButtonClass } from "@/lib/button-styles";
import { releaseCanvas } from "@/lib/canvas-safe";
import {
  classifyCameraStartError,
  clearCameraPermissionDenied,
  LIVE_CAMERA_START_TIMEOUT_MS,
  LIVE_CAPTURE_NO_FRAME,
  LIVE_CAPTURE_SAVE_FAILED,
  liveCaptureProblem,
  markCameraPermissionDenied,
  type CameraStartFailure,
} from "@/lib/camera-access";

export function LiveCameraFrame({
  angle,
  busy,
  onCapture,
  onUnavailable,
  onUseNative,
}: {
  angle: PhotoAngle;
  busy: boolean;
  onCapture: (file: File) => void;
  onUnavailable: (reason: CameraStartFailure) => void;
  onUseNative: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const unavailableRef = useRef(onUnavailable);
  unavailableRef.current = onUnavailable;
  const [ready, setReady] = useState(false);
  const [captureError, setCaptureError] = useState("");
  const guide = framingForAngle(angle);

  useEffect(() => {
    let cancelled = false;
    let started = false;
    const timeoutId = window.setTimeout(() => {
      if (cancelled || started) return;
      cancelled = true;
      stopStream();
      unavailableRef.current("timeout");
    }, LIVE_CAMERA_START_TIMEOUT_MS);

    function stopStream() {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }

    function loseCamera(reason: CameraStartFailure) {
      if (cancelled) return;
      cancelled = true;
      window.clearTimeout(timeoutId);
      stopStream();
      setReady(false);
      unavailableRef.current(reason);
    }

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        loseCamera("missing");
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" } },
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) {
          loseCamera("unavailable");
          return;
        }
        video.srcObject = stream;
        await video.play();
        if (cancelled) return;
        started = true;
        window.clearTimeout(timeoutId);
        clearCameraPermissionDenied();
        setReady(true);
        setCaptureError("");
        const onTrackLost = () => loseCamera("ended");
        for (const track of stream.getVideoTracks()) {
          track.addEventListener("ended", onTrackLost);
        }
        video.addEventListener("error", onTrackLost);
      } catch (error) {
        const reason = classifyCameraStartError(error);
        if (reason === "denied") markCameraPermissionDenied();
        loseCamera(reason);
      }
    }

    void start();
    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      stopStream();
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const stream = streamRef.current;
      const video = videoRef.current;
      const track = stream?.getVideoTracks()[0];
      if (!track || track.readyState === "ended" || track.muted || !video?.videoWidth) {
        unavailableRef.current("ended");
        return;
      }
      if (video.paused) {
        void video.play().catch(() => unavailableRef.current("ended"));
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [ready]);

  const capture = () => {
    const video = videoRef.current;
    if (busy) return;
    if (!video || !video.videoWidth) {
      setCaptureError(LIVE_CAPTURE_NO_FRAME);
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      // iPhone out of photo memory: free this canvas so the next tap can work.
      releaseCanvas(canvas);
      setCaptureError(LIVE_CAPTURE_SAVE_FAILED);
      return;
    }
    ctx.drawImage(video, 0, 0);
    canvas.toBlob(
      (blob) => {
        releaseCanvas(canvas);
        const problem = liveCaptureProblem(video.videoWidth, blob);
        if (problem || !blob) {
          setCaptureError(problem ?? LIVE_CAPTURE_SAVE_FAILED);
          return;
        }
        setCaptureError("");
        onCapture(new File([blob], "capture.jpg", { type: "image/jpeg" }));
      },
      "image/jpeg",
      0.92
    );
  };

  return (
    <div className="space-y-3">
      <div className="relative overflow-hidden rounded-xl bg-black aspect-[4/3]">
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className="h-full w-full object-cover"
          aria-label="Live camera"
        />
        <FramingOutline style={guide.style} kind={guide.kind} />
      </div>
      <p className="text-sm text-amber-100/90 leading-relaxed">{guide.tip}</p>
      {captureError && (
        <p className="text-center text-sm font-medium text-red-300" data-testid="live-capture-error">
          {captureError}
        </p>
      )}
      <button
        type="button"
        onClick={capture}
        disabled={!ready || busy}
        className={`photo-take-btn w-full h-16 rounded-2xl active:scale-[0.98] transition-all shadow-card flex items-center justify-center gap-3 font-bold text-lg ${primaryButtonClass}`}
      >
        <Camera className="h-7 w-7" />
        {busy ? "Saving photo…" : ready ? "Capture" : "Starting camera…"}
      </button>
      <button
        type="button"
        onClick={onUseNative}
        disabled={busy}
        className="w-full min-h-[44px] text-sm font-semibold text-emerald-300 underline underline-offset-2"
      >
        Use phone camera instead
      </button>
    </div>
  );
}
