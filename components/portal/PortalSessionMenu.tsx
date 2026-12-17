"use client";

import { PortalLink } from "@/components/portal/PortalLink";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, LogOut, UserRound } from "lucide-react";

export function PortalSessionMenu({
  userName,
  userRoleLabel,
  workspaceName,
  workspaceDescription,
  billedToName,
  showBilledTo,
  showDevBypassSession,
  hasSession,
}: {
  userName: string;
  userRoleLabel: string;
  workspaceName: string;
  workspaceDescription: string;
  billedToName?: string;
  showBilledTo: boolean;
  showDevBypassSession: boolean;
  hasSession: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    function onPointerDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }

    function onEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    }

    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onEscape);
    };
  }, []);

  return (
    <div ref={containerRef} className="relative z-30 ml-auto">
      <button
        type="button"
        onClick={() => setIsOpen((value) => !value)}
        className="flex items-center gap-3 rounded border border-slate-200 px-3 py-2 text-left hover:bg-emerald-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tealbrand-700"
        aria-expanded={isOpen}
        aria-controls={isOpen ? "portal-session-details" : undefined}
      >
        <UserRound aria-hidden="true" className="h-4 w-4 shrink-0 text-emerald-800" />
        <span className="text-sm font-semibold text-emerald-950">{userName}</span>
        <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-slate-600 transition ${isOpen ? "rotate-180" : ""}`} />
      </button>

      {isOpen ? (
        <div id="portal-session-details" className="absolute right-0 top-[calc(100%+0.5rem)] w-64 max-w-[calc(100vw-2rem)] rounded border border-slate-200 bg-white p-4 text-sm text-slate-700 shadow-lg">
          <div className="space-y-3">
            <p className="text-xs capitalize text-slate-600">{userRoleLabel}</p>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-emerald-800">Workspace</p>
              <p className="mt-1 font-medium text-emerald-950">{workspaceName}</p>
              <p className="text-xs text-slate-600">{workspaceDescription}</p>
            </div>
            {showBilledTo && billedToName ? (
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-emerald-800">Billed To</p>
                <p className="mt-1 font-medium text-emerald-950">{billedToName}</p>
                <p className="text-xs text-slate-600">Seats and usage stay with the subscriber that owns this login.</p>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2 pt-1">
              <PortalLink
                href="/portal/account"
                onClick={() => setIsOpen(false)}
                className="rounded border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-emerald-950 transition hover:bg-emerald-50"
              >
                Account
              </PortalLink>
              {showDevBypassSession ? (
                <form action="/portal/dev-logout" method="post">
                  <button
                    type="submit"
                    className="inline-flex items-center gap-2 rounded border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-emerald-950 transition hover:bg-emerald-50"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>End test session</span>
                  </button>
                </form>
              ) : null}
              {hasSession ? (
                <form action="/api/portal/logout" method="post">
                  <button
                    type="submit"
                    className="inline-flex items-center gap-2 rounded border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-emerald-950 transition hover:bg-emerald-50"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Log out</span>
                  </button>
                </form>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
