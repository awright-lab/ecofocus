"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import {
  Activity,
  BarChart3,
  Bell,
  ChevronDown,
  CircleHelp,
  Gauge,
  Home,
  LifeBuoy,
  PanelsTopLeft,
  Pin,
  PinOff,
  ShieldCheck,
  Users,
} from "lucide-react";
import { toInternalPortalPath } from "@/lib/portal/host";
import { cx } from "@/lib/utils";
import type { PortalRole } from "@/lib/portal/types";
import { PortalLink, PortalLinkIcon } from "./PortalLink";

const clientNavItems = [
  { href: "/portal/home", label: "Home", icon: Home },
  { href: "/portal/workspaces", label: "Switch Workspace", icon: PanelsTopLeft },
  { href: "/portal/dashboards", label: "Dashboards", icon: BarChart3 },
  { href: "/portal/support", label: "Support", icon: LifeBuoy },
  { href: "/portal/help", label: "Help", icon: CircleHelp },
  { href: "/portal/team", label: "Team", icon: Users },
];

const supportAdminNavSections = [
  {
    title: "Operations",
    items: [
      { href: "/portal/home", label: "Overview", icon: Home },
      { href: "/portal/admin/support", label: "Support Queue", icon: LifeBuoy },
      { href: "/portal/admin/audit", label: "Audit", icon: Activity },
    ],
  },
  {
    title: "Client workspaces",
    items: [
      { href: "/portal/admin/workspaces", label: "Manage Workspaces", icon: PanelsTopLeft },
      { href: "/portal/workspaces", label: "Workspace Directory", icon: Users },
      { href: "/portal/admin/library", label: "Dashboard Library", icon: BarChart3 },
      { href: "/portal/admin/dashboards", label: "Dashboard Access", icon: ShieldCheck },
    ],
  },
  {
    title: "Usage",
    items: [
      { href: "/portal/admin/usage", label: "Usage Controls", icon: Gauge },
    ],
  },
  {
    title: "Help",
    items: [{ href: "/portal/help", label: "Knowledge Base", icon: CircleHelp }],
  },
] as const;

export function PortalSidebar({
  role,
  showWorkspaceDirectory,
  supportNotificationCount = 0,
}: {
  role: PortalRole;
  showWorkspaceDirectory: boolean;
  supportNotificationCount?: number;
}) {
  const normalizedPathname = toInternalPortalPath(usePathname());
  const isDashboardViewer = /^\/portal\/dashboards\/[^/]+\/?$/.test(normalizedPathname);
  const canManageTeam = role === "client_admin" || role === "agency_admin" || role === "support_admin";
  const [menuOpen, setMenuOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [expandedPath, setExpandedPath] = useState<string | null>(null);
  const compact = isDashboardViewer && !pinned;
  const overlayOpen = compact && expandedPath === normalizedPathname;
  const hideLabels = compact && !overlayOpen;

  useEffect(() => {
    if (!overlayOpen) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") setExpandedPath(null);
    }
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [overlayOpen]);

  function expandNavigation() {
    if (isDashboardViewer) setExpandedPath(normalizedPathname);
  }

  const sections = role === "support_admin"
    ? supportAdminNavSections
    : [{ title: "Portal", items: clientNavItems }];
  const visibleSections = sections.map((section) => ({
    ...section,
    items: section.items.filter(({ href }) =>
      (href !== "/portal/workspaces" || showWorkspaceDirectory) &&
      (href !== "/portal/team" || canManageTeam)),
  }));

  return (
    <aside
      data-dashboard-viewer={isDashboardViewer || undefined}
      className={cx("peer w-full shrink-0 bg-[#102d2a] text-white", compact ? "lg:w-14" : "lg:w-56")}
    >
      <div
        className={cx(
          "py-2 lg:sticky lg:top-0 lg:py-5",
          overlayOpen && "lg:z-40 lg:w-56 lg:bg-[#102d2a] lg:shadow-xl",
        )}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse" || event.pointerType === "pen") expandNavigation();
        }}
        onPointerLeave={(event) => {
          if (!event.currentTarget.contains(document.activeElement)) setExpandedPath(null);
        }}
        onFocus={expandNavigation}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(":hover")) {
            setExpandedPath(null);
          }
        }}
      >
        <button
          type="button"
          aria-expanded={menuOpen}
          aria-controls="portal-navigation"
          onClick={() => setMenuOpen((open) => !open)}
          className="flex min-h-10 w-full items-center justify-between px-4 text-sm font-semibold focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-white lg:hidden"
        >
          Portal menu
          <ChevronDown aria-hidden="true" className={`h-4 w-4 ${menuOpen ? "rotate-180" : ""}`} />
        </button>
        {isDashboardViewer ? (
          <button
            type="button"
            aria-label="Pin navigation"
            aria-pressed={pinned}
            title={pinned ? "Unpin navigation" : "Pin navigation"}
            onClick={() => setPinned((value) => !value)}
            className="mb-2 hidden min-h-10 w-full items-center gap-3 pl-5 pr-4 text-sm font-medium text-emerald-100 hover:bg-white/10 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-white lg:flex"
          >
            {pinned ? <PinOff aria-hidden="true" className="h-4 w-4 shrink-0" /> : <Pin aria-hidden="true" className="h-4 w-4 shrink-0" />}
            <span className={cx("whitespace-nowrap", hideLabels && "lg:sr-only")}>{pinned ? "Unpin navigation" : "Pin navigation"}</span>
          </button>
        ) : null}
        <div id="portal-navigation" className={`gap-y-4 sm:grid-cols-2 lg:mt-0 lg:grid lg:grid-cols-1 ${menuOpen ? "mt-3 grid" : "hidden"}`}>
          {visibleSections.map((section) => (
            <div key={section.title}>
              {role === "support_admin" ? (
                <p className={cx("whitespace-nowrap px-4 text-xs font-medium text-emerald-100/80", hideLabels && "lg:invisible")}>
                  {section.title}
                </p>
              ) : null}
              <nav aria-label={section.title} className="mt-1 grid">
                {section.items.map(({ href, label, icon: Icon }) => {
                  const isActive = normalizedPathname === href || normalizedPathname.startsWith(`${href}/`);
                  return (
                    <PortalLink
                      key={href}
                      href={href}
                      aria-current={isActive ? "page" : undefined}
                      onClick={() => {
                        setMenuOpen(false);
                        setExpandedPath(null);
                      }}
                      className={cx(
                        "relative flex min-h-10 items-center gap-3 border-l-[3px] py-2 pl-[13px] pr-4 text-sm font-medium transition focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-white",
                        isDashboardViewer && "lg:pl-[17px]",
                        isActive
                          ? "border-teal-300 bg-white/[.14] font-semibold text-white"
                          : "border-transparent text-white/90 hover:bg-white/10 hover:text-white",
                      )}
                    >
                      <PortalLinkIcon>
                        <Icon aria-hidden="true" className="h-4 w-4" />
                      </PortalLinkIcon>
                      <span className={hideLabels ? "lg:sr-only" : undefined}>{label}</span>
                      {href === "/portal/support" && supportNotificationCount > 0 ? (
                        <span className={cx(
                          "ml-auto inline-flex min-w-5 items-center justify-center rounded-sm bg-rose-600 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-white",
                          hideLabels && "lg:absolute lg:right-1 lg:top-1 lg:min-w-3 lg:px-0.5 lg:text-[9px]",
                        )}>
                          <Bell aria-hidden="true" className={cx("mr-1 h-3 w-3", hideLabels && "lg:hidden")} />
                          <span aria-label={`${supportNotificationCount} unread updates`}>{supportNotificationCount > 9 ? "9+" : supportNotificationCount}</span>
                        </span>
                      ) : null}
                    </PortalLink>
                  );
                })}
              </nav>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
