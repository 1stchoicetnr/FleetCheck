"use client";

import { useId, type ReactNode } from "react";

/**
 * Native rear-camera picker. A label tap is a direct user gesture, which
 * Samsung Android, WebView, and Chrome honor more reliably than a hidden
 * file input opened with element.click().
 */
export function NativeCameraField({
  disabled = false,
  onFile,
  className = "",
  children,
}: {
  disabled?: boolean;
  onFile: (file: File) => void;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className={`${className} ${disabled ? "pointer-events-none" : "cursor-pointer"}`}
    >
      <input
        id={id}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onFile(file);
          event.target.value = "";
        }}
      />
      {children}
    </label>
  );
}
