"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, Eye, ShieldAlert } from "lucide-react";
import type { PortalPreviewRole } from "@/lib/portal/types";

function formatRoleLabel(role: PortalPreviewRole | "off") {
  if (role === "off") return "EcoFocus admin";
  return role.replace("_", " ");
}

export function PreviewModeControls({
  workspaceName,
  previewRole,
  previewableRoles,
  showWhenInactive = false,
  workspaceId,
}: {
  workspaceName: string;
  previewRole: PortalPreviewRole | null;
  previewableRoles: PortalPreviewRole[];
  showWhenInactive?: boolean;
  workspaceId?: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    setIsOpen(false);
  }, [previewRole]);

  if (!previewableRoles.length || (!workspaceId && !previewRole && !showWhenInactive)) {
    return null;
  }

  function updatePreview(role: PortalPreviewRole | "off") {
    setError(null);
    startTransition(async () => {
      try {
        const response = await fetch("/api/portal/preview", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ role, companyId: workspaceId }),
        });

        const data = (await response.json()) as { error?: string };
        if (!response.ok) {
          setError(data.error || "Unable to switch preview mode.");
          return;
        }

        setIsOpen(false);
        if (workspaceId) {
          // Load navigation and workspace data using the newly set preview cookies.
          window.location.assign("/portal/home");
          return;
        }
        if (role === "off") {
          router.push("/portal/home");
        }
        router.refresh();
      } catch {
        setError("Unable to switch preview mode.");
      }
    });
  }

  if (workspaceId) {
    return (
      <div>
        <div role="group" aria-label={`Read-only preview of ${workspaceName}`} className="flex flex-wrap gap-2">
          {previewableRoles.map((role) => (
            <button
              key={role}
              type="button"
              disabled={isPending}
              onClick={() => updatePreview(role)}
              className="inline-flex min-h-10 items-center gap-2 rounded border border-emerald-900/25 px-3 text-sm font-semibold text-emerald-900 hover:bg-emerald-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tealbrand-700 disabled:opacity-60"
            >
              <Eye aria-hidden="true" className="h-4 w-4" />
              Preview as {formatRoleLabel(role)}
            </button>
          ))}
        </div>
        {error ? <p role="alert" className="mt-2 text-sm text-rose-700">{error}</p> : null}
      </div>
    );
  }

  const currentLabel = formatRoleLabel(previewRole || "off");

  return (
    <div className="fixed bottom-5 right-5 z-50 w-[min(360px,calc(100vw-2rem))]">
      <details
        open={isOpen}
        onToggle={(event) => setIsOpen(event.currentTarget.open)}
        className="overflow-hidden rounded-md border border-slate-900/10 bg-slate-950 text-white shadow-lg"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.22em] text-emerald-200">
              <Eye className="h-3.5 w-3.5" />
              <span>Support Preview</span>
            </div>
            <p className="mt-2 text-sm font-semibold text-white">Viewing {workspaceName}</p>
            <p className="text-xs text-emerald-100/80">Current mode: {currentLabel}</p>
          </div>
          <ChevronDown className="h-4 w-4 shrink-0 text-emerald-100 transition [&_details[open]_&]:rotate-180" />
        </summary>

        <div className="border-t border-white/10 px-4 py-4">
          <div className="rounded-md border border-amber-300/20 bg-amber-300/10 p-3 text-xs leading-5 text-amber-100">
            <div className="flex items-center gap-2 font-semibold text-amber-50">
              <ShieldAlert className="h-4 w-4" />
              <span>Read-only simulation</span>
            </div>
            <p className="mt-1">
              This mode renders the portal like a workspace member would see it, but blocks account,
              invite, ticket, and configuration changes.
            </p>
          </div>

          <div className="mt-4 space-y-2">
            <button
              type="button"
              onClick={() => updatePreview("off")}
              disabled={isPending}
              className="w-full rounded border border-rose-300/25 bg-rose-400/10 px-3 py-3 text-left text-sm text-white transition hover:bg-rose-400/15"
            >
              <div className="font-semibold">Exit preview</div>
              <div className="mt-1 text-xs text-rose-100/80">
                Return to the full EcoFocus admin workspace.
              </div>
            </button>

            {previewableRoles.map((role) => {
              const active = previewRole === role;
              return (
                <button
                  key={role}
                  type="button"
                  onClick={() => updatePreview(role)}
                  disabled={isPending}
                  className={`w-full rounded border px-3 py-3 text-left text-sm transition ${
                    active
                      ? "border-emerald-300 bg-emerald-500/15 text-white"
                      : "border-white/10 bg-white/5 text-emerald-50/85 hover:bg-white/10"
                  }`}
                >
                  <div className="font-semibold">{formatRoleLabel(role)}</div>
                  <div className="mt-1 text-xs text-emerald-100/70">Render navigation and permissions as this workspace role.</div>
                </button>
              );
            })}
          </div>

          {error ? <p className="mt-3 text-xs font-medium text-rose-300">{error}</p> : null}
        </div>
      </details>
    </div>
  );
}
