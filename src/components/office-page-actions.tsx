"use client";

import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { officeCheckoutNavLinks } from "@/lib/office-nav";
import type { MenuUser } from "@/lib/home-menu";
import { cn } from "@/lib/utils";

const tapTarget =
  "inline-flex min-h-[44px] items-center justify-center rounded-full px-4 text-sm font-semibold touch-manipulation select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4ade80] focus-visible:ring-offset-2 focus-visible:ring-offset-[#101012]";

/** Refresh and other page actions. Distinct from navigation pills. */
export const officeActionButtonClass = cn(
  tapTarget,
  "gap-1.5 border border-line bg-raised text-ink hover:bg-line active:bg-line"
);

/** Office page navigation. 44px tap height with room between pills. */
export const officeNavPillClass = cn(
  tapTarget,
  "border border-[#166534] bg-surface text-[#4ade80] hover:bg-[#052e16] active:bg-[#052e16]"
);

export function OfficeRefreshButton({
  onClick,
  label = "Refresh from server",
}: {
  onClick: () => void;
  label?: string;
}) {
  return (
    <button type="button" onClick={onClick} className={officeActionButtonClass}>
      <RefreshCw className="h-4 w-4" aria-hidden="true" />
      {label}
    </button>
  );
}

export function OfficeNavPill({
  href,
  children,
}: {
  href: string;
  children: string;
}) {
  return (
    <Link href={href} className={officeNavPillClass}>
      {children}
    </Link>
  );
}

export function OfficeCheckoutNav({
  user,
  onRefresh,
}: {
  user: MenuUser;
  onRefresh: () => void;
}) {
  const links = officeCheckoutNavLinks(user);
  return (
    <div className="space-y-3">
      <OfficeRefreshButton onClick={onRefresh} />
      <nav aria-label="Office pages" className="flex flex-wrap gap-2.5">
        {links.map((link) => (
          <OfficeNavPill key={link.href} href={link.href}>
            {link.label}
          </OfficeNavPill>
        ))}
      </nav>
    </div>
  );
}
