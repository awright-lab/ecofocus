"use client";

import { useState } from "react";

export function AdminWorkspaceDisplayrEnrollment({
  companyId,
  initialEnabled,
}: {
  companyId: string;
  initialEnabled: boolean | null;
}) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function changeEnrollment() {
    setSaving(true);
    setError(null);

    try {
      const response = await fetch(`/api/portal/admin/workspaces/${encodeURIComponent(companyId)}/displayr-enrollment`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !enabled }),
      });
      const data = await response.json() as { enabled?: boolean; error?: string } | null;

      if (!response.ok || typeof data?.enabled !== "boolean") {
        setError(data?.error || "Couldn’t update automatic Displayr setup. Try again.");
        return;
      }

      setEnabled(data.enabled);
    } catch {
      setError("Couldn’t confirm the change. Reload the page to check the current setting.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="workspace-displayr-enrollment" className="rounded-md border border-slate-200 bg-white p-5 sm:p-6 xl:col-span-2">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 id="workspace-displayr-enrollment" className="text-lg font-semibold tracking-tight text-slate-950">Automatic Displayr setup</h2>
            <span role="status" className={`rounded-sm px-2 py-0.5 text-xs font-semibold ${enabled ? "bg-emerald-100 text-emerald-900" : "bg-slate-100 text-slate-700"}`}>
              {enabled === null ? "Unavailable" : enabled ? "Enabled" : "Disabled"}
            </span>
          </div>
          <p id="workspace-displayr-enrollment-details" className="mt-1.5 text-sm leading-relaxed text-slate-600">
            {enabled === null
              ? "This setting couldn’t be loaded. Reload the page to try again."
              : enabled
                ? "Active home workspace members with full access can get automatic Displayr setup. Disabling removes dashboard access granted by this setting on a later sync."
                : "After assigning mapped dashboards, enable this to automatically set up Displayr for active home workspace members with full access."}
          </p>
        </div>
        {enabled === null ? null : (
          <button
            type="button"
            onClick={changeEnrollment}
            disabled={saving}
            aria-describedby="workspace-displayr-enrollment-details"
            className="inline-flex min-h-10 items-center rounded border border-emerald-900/25 px-3 text-sm font-semibold text-emerald-900 hover:bg-emerald-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tealbrand-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving ? "Saving…" : enabled ? "Disable automatic setup" : "Enable automatic setup"}
          </button>
        )}
      </div>
      {error ? <p role="alert" className="mt-3 text-sm font-medium text-rose-700">{error}</p> : null}
    </section>
  );
}
