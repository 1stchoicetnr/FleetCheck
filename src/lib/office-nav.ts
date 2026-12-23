import {
  canReviewAccessRequests,
  settingsSections,
  type MenuUser,
} from "./home-menu";

export type OfficeNavLink = {
  href: string;
  label: string;
};

/** Page links on Office checkout reports. Refresh stays a separate action. */
export function officeCheckoutNavLinks(user: MenuUser): OfficeNavLink[] {
  const links: OfficeNavLink[] = [
    { href: "/vehicles", label: "Units" },
    { href: "/office/stuck", label: "Stuck checks" },
    { href: "/office/feedback", label: "App feedback" },
  ];
  if (settingsSections(user).length > 0) {
    links.push({ href: "/settings", label: "Settings" });
  }
  if (canReviewAccessRequests(user)) {
    links.push({ href: "/office/people", label: "People and invites" });
  }
  return links;
}
