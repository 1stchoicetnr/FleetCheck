"use client";

import type { ReactNode } from "react";
import { BetaNotice } from "@/components/beta-notice";
import { CameraPermissionBanner } from "@/components/camera-permission-banner";

export default function CheckoutLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="checkout-beta-slot">
        <div className="beta-notice-slot mx-auto w-full max-w-lg px-4 pt-2">
          <BetaNotice />
        </div>
        <div className="mx-auto w-full max-w-lg px-4 pt-2 empty:hidden">
          <CameraPermissionBanner />
        </div>
        {children}
      </div>
    </>
  );
}
