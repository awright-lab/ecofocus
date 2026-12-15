"use client";
import { useEffect, useState } from "react";
type Viewer = {
  userId: string;
  name: string;
  status: string;
  reason: string | null;
  checkedAt: string | null;
  provisioning?: {
    stage: string;
    reason: string | null;
    invitationAttempted?: boolean;
    canRetryInvitation?: boolean;
    canResumeInvitation?: boolean;
    canTraceInvitation?: boolean;
    canRetryRepairedInvitation?: boolean;
  } | null;
};
const onboardingLabels: Record<string, string> = {
  queued: "Viewer setup queued",
  invitation_pending: "Waiting for the Displayr invitation",
  activation_pending: "Activating the viewer",
  credentials_verified: "Viewer activated; checking dashboard permissions",
  ready: "Viewer setup complete",
  needs_attention: "Viewer setup needs attention",
};
const onboardingReasons: Record<string, string> = {
  account_lookup_ambiguous:
    "The Displayr account could not be identified safely. Check the company’s user list before retrying setup.",
  existing_account_credentials:
    "An existing viewer could not sign in with its saved credentials. Review the account before retrying.",
  invitation_not_verified:
    "The invitation could not be verified. Review the provisioning mailbox.",
  activation_requires_review:
    "Activation could not be confirmed. Check the viewer account before retrying.",
  provisioning_timeout:
    "Setup did not finish within one day. Review the worker and mailbox connection.",
  invitation_retry_requested:
    "The worker will check for an existing invitation before retrying.",
  invitation_retry_attempted:
    "One automatic retry was authorized. Waiting for the invitation.",
  invitation_trace_requested:
    "The worker will check for an existing invitation before tracing the retry.",
  invitation_trace_attempted:
    "The traced retry reached submission. Waiting for the invitation.",
  invitation_repair_verified:
    "The viewing group was verified for a one-time invitation retry.",
  invitation_repair_requested:
    "The worker will check for an existing invitation before retrying with the verified viewing group.",
  invitation_repair_attempted:
    "The retry with the verified viewing group was authorized. Waiting for the invitation.",
};
type InvitationAction = "retry_invitation" | "resume_expired_invitation" | "trace_invitation" | "retry_repaired_invitation";
const reasonLabels: Record<string, string> = {
  "group_update_failed:administrator_login":
    "Displayr administrator sign-in failed.",
  "group_update_failed:browser_setup":
    "The permission worker could not start its browser session.",
  "group_update_failed:account_page":
    "The worker could not open Displayr account settings.",
  "group_update_failed:viewer_lookup":
    "The worker could not uniquely locate this viewer in Displayr account settings.",
  "group_update_failed:edit_page":
    "The worker could not open the viewer’s settings.",
  "group_update_failed:edit_form":
    "The viewer’s group-edit form did not match the expected account and controls.",
  "group_update_failed:group_submission":
    "The viewer’s group update could not be submitted successfully.",
  "group_update_failed:group_readback":
    "The worker could not reload the saved group membership.",
  viewer_not_enrolled:
    "This viewer is not yet enrolled in managed permission synchronization.",
  mapping_required: "A dashboard needs a verified report/group mapping.",
  viewer_missing: "This user needs a provisioned Displayr viewer.",
  administrator_unavailable:
    "The synchronization service needs its Displayr administrator connection.",
  group_update_failed: "Displayr permissions could not be updated.",
  group_readback_failed: "The group changes could not be confirmed.",
  verification_expired: "Permissions need to be checked again.",
  assignments_changed:
    "Workspace assignments changed; synchronization is pending.",
};
const numericId = /^[1-9][0-9]{0,15}$/;

function projectIdFromDisplayrUrl(value: string) {
  try {
    const url = new URL(value);
    const projectId = url.searchParams.get("project_id");
    return url.origin === "https://app.displayr.com" &&
      url.pathname === "/Dashboard" &&
      projectId && numericId.test(projectId)
      ? projectId
      : "";
  } catch {
    return "";
  }
}

export function DisplayrPermissionPanel({
  companyId,
  dashboardSlug,
  sourceUrl,
}: {
  companyId: string;
  dashboardSlug: string;
  sourceUrl: string;
}) {
  const [assignedUrl, setAssignedUrl] = useState("");
  const [projectId, setProjectId] = useState("");
  const [groups, setGroups] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [viewers, setViewers] = useState<Viewer[]>([]);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [retryingUserId, setRetryingUserId] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [copyFeedback, setCopyFeedback] = useState<{ userId: string; message: string } | null>(null);
  const savedProjectId = projectIdFromDisplayrUrl(assignedUrl);
  const enteredProjectId = projectId.trim();
  const groupIds = groups.split(",").map((id) => id.trim()).filter(Boolean);
  const assignmentSaved = Boolean(assignedUrl.trim()) && assignedUrl === sourceUrl.trim();
  const validProject = numericId.test(enteredProjectId) &&
    (!savedProjectId || enteredProjectId === savedProjectId);
  const validGroups = groupIds.length > 0 && groupIds.length <= 20 && groupIds.every((id) => numericId.test(id));
  const canSave = !loading && !saving && assignmentSaved && validProject && validGroups && confirmed;
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setMessage("");
    setConfirmed(false);
    setCopyFeedback(null);
    fetch(
      `/api/portal/admin/displayr/permissions?companyId=${encodeURIComponent(companyId)}&dashboardSlug=${encodeURIComponent(dashboardSlug)}`,
      { cache: "no-store", signal: abort.signal },
    )
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok)
          throw new Error(data.error || "Could not load permissions.");
        return data;
      })
      .then((data) => {
        const savedUrl = typeof data.sourceUrl === "string" ? data.sourceUrl : "";
        const currentBinding = data.binding?.source_url === savedUrl ? data.binding : null;
        setAssignedUrl(savedUrl);
        setProjectId(String(currentBinding?.project_id || projectIdFromDisplayrUrl(savedUrl)));
        setGroups(currentBinding?.group_ids?.join(", ") || "");
        setViewers(data.viewers || []);
        if (data.binding && data.binding.source_url !== data.sourceUrl)
          setMessage(
            "The dashboard URL changed. Save the assignment, then confirm its report and groups again.",
          );
      })
      .catch((error) => {
        if (!abort.signal.aborted) setMessage(error.message);
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [companyId, dashboardSlug, refresh]);

  async function copyPortalUserId(userId: string) {
    try {
      await navigator.clipboard.writeText(userId);
      setCopyFeedback({ userId, message: "Copied" });
    } catch {
      setCopyFeedback({ userId, message: "Select the ID to copy it manually." });
    }
  }

  async function requestInvitation(userId: string, action: InvitationAction) {
    setRetryingUserId(userId);
    setMessage("");
    try {
      const response = await fetch("/api/portal/admin/displayr/permissions", {
        method: "POST",
        referrerPolicy: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          userId,
          companyId,
          dashboardSlug,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not request Displayr invitation recovery.");
      setLoading(true);
      setRefresh((value) => value + 1);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not request Displayr invitation recovery.");
    } finally {
      setRetryingUserId(null);
    }
  }

  async function save() {
    if (!canSave) return;
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/portal/admin/displayr/permissions", {
        method: "POST",
        referrerPolicy: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId,
          dashboardSlug,
          projectId: enteredProjectId,
          groupIds,
          viewOnlyConfirmed: confirmed,
        }),
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(data.error || "Could not save mapping.");
      setRefresh((v) => v + 1);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Could not save mapping.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <section
      className="space-y-4 rounded-md border border-slate-200 bg-white p-4"
      aria-label="Displayr permissions"
    >
      <div>
        <h3 className="font-semibold text-slate-950">Displayr permissions</h3>
        <p className="mt-1 text-sm text-slate-600">
          Save the workspace assignment above first. Then map its report to
          restricted viewing groups. Each member uses their own viewer account.
        </p>
      </div>
      <label className="block text-sm font-medium">
        Displayr project ID
        <input
          className="mt-1 w-full rounded border border-slate-300 p-2"
          value={projectId}
          onChange={(e) => {
            const value = e.target.value;
            setProjectId(projectIdFromDisplayrUrl(value) || value);
            setConfirmed(false);
          }}
          inputMode="numeric"
          aria-invalid={Boolean(enteredProjectId) && !validProject}
          disabled={loading || saving}
        />
        <span className="mt-1 block text-xs font-normal text-slate-600">
          Use the number after project_id in the published URL. The portal fills it in when available.
        </span>
        {enteredProjectId && !validProject ? (
          <span className="mt-1 block text-xs font-normal text-rose-700">
            {savedProjectId
              ? "Use the project ID from the saved dashboard URL."
              : "Enter the numeric project ID."}
          </span>
        ) : null}
      </label>
      <label className="block text-sm font-medium">
        Viewing group IDs, separated by commas
        <input
          className="mt-1 w-full rounded border border-slate-300 p-2"
          value={groups}
          onChange={(e) => {
            setGroups(e.target.value);
            setConfirmed(false);
          }}
          aria-invalid={Boolean(groups.trim()) && !validGroups}
          disabled={loading || saving}
        />
        {groups.trim() && !validGroups ? (
          <span className="mt-1 block text-xs font-normal text-rose-700">
            Enter up to 20 numeric viewing group IDs separated by commas.
          </span>
        ) : null}
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
          disabled={loading || saving}
        />
        I confirmed these groups grant view-only access to this report, without
        broader dashboard or editing access.
      </label>
      <div className="flex gap-3">
        <button
          type="button"
          onClick={save}
          disabled={!canSave}
          className="rounded bg-emerald-700 px-3 py-2 text-sm text-white disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save Displayr mapping"}
        </button>
        <button
          type="button"
          onClick={() => setRefresh((v) => v + 1)}
          disabled={loading || saving}
          className="rounded border px-3 py-2 text-sm"
        >
          Refresh status
        </button>
      </div>
      {!loading && !assignmentSaved && (
        <p className="text-sm text-amber-800">
          Enter the published link in Displayr dashboard URL and save workspace access first.
        </p>
      )}
      {message && (
        <p role="status" className="text-sm text-amber-800">
          {message}
        </p>
      )}
      <p className="text-xs text-slate-600">
        Portal assignment and Displayr synchronization are separate. “Verified”
        means the worker confirmed the viewer’s group membership against the
        current assignments.
      </p>
      {loading ? (
        <p className="text-sm">Loading permissions…</p>
      ) : (
        <ul className="space-y-2">
          {viewers.map((viewer) => (
            <li
              key={viewer.userId}
              className="rounded-md bg-slate-50 p-3 text-sm"
            >
              <strong>{viewer.name}</strong>
              <span className="ml-2">
                {viewer.status === "verified"
                  ? "Verified"
                  : viewer.status === "needs_attention"
                    ? "Needs attention"
                    : viewer.status === "syncing"
                      ? "Synchronizing"
                      : "Pending"}
              </span>
              {viewer.provisioning && (
                <p className="mt-1 text-slate-600">
                  {onboardingLabels[viewer.provisioning.stage] ||
                    "Viewer setup pending"}
                  {viewer.provisioning.reason &&
                    ` — ${onboardingReasons[viewer.provisioning.reason] || onboardingReasons[viewer.provisioning.reason.split(":")[0]] || "Review the provisioning service."}`}
                </p>
              )}
              {viewer.provisioning?.stage === "invitation_pending" &&
                !viewer.provisioning.reason &&
                typeof viewer.provisioning.invitationAttempted === "boolean" && (
                <p className="mt-1 text-slate-600">
                  {viewer.provisioning.invitationAttempted
                    ? "An earlier invitation attempt was recorded."
                    : "The worker is still preparing the invitation."}
                </p>
              )}
              {viewer.provisioning?.canResumeInvitation && (
                <p className="mt-1 text-slate-600">
                  The worker checks the provisioning inbox and Displayr user list before sending another invitation.
                </p>
              )}
              {(viewer.provisioning?.canRetryInvitation || viewer.provisioning?.canResumeInvitation) && (
                <button
                  type="button"
                  disabled={retryingUserId !== null || saving}
                  onClick={() => requestInvitation(
                    viewer.userId,
                    viewer.provisioning?.canResumeInvitation ? "resume_expired_invitation" : "retry_invitation",
                  )}
                  className="mt-2 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:border-emerald-400 hover:text-emerald-700 disabled:opacity-50"
                >
                  {retryingUserId === viewer.userId
                    ? "Requesting…"
                    : viewer.provisioning?.canResumeInvitation
                      ? "Resume Displayr setup"
                      : "Retry invitation automatically"}
                </button>
              )}
              {viewer.provisioning?.canTraceInvitation && (
                <button
                  type="button"
                  disabled={retryingUserId !== null || saving}
                  onClick={() => requestInvitation(viewer.userId, "trace_invitation")}
                  className="mt-2 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                >
                  {retryingUserId === viewer.userId ? "Requesting…" : "Retry and trace invitation"}
                </button>
              )}
              {viewer.provisioning?.canRetryRepairedInvitation && (
                <button
                  type="button"
                  disabled={retryingUserId !== null || saving}
                  onClick={() => requestInvitation(viewer.userId, "retry_repaired_invitation")}
                  className="mt-2 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:border-emerald-400 hover:text-emerald-700 disabled:opacity-50"
                >
                  {retryingUserId === viewer.userId ? "Requesting…" : "Retry invitation with verified viewing group"}
                </button>
              )}
              {viewer.reason && (
                <p className="mt-1 text-slate-600">
                  {reasonLabels[viewer.reason] ||
                    "Synchronization needs attention."}
                </p>
              )}
              {viewer.reason === "viewer_not_enrolled" && (
                <div className="mt-2 space-y-2 text-xs">
                  <p className="text-slate-600">
                    Portal user ID <code className="select-all break-all text-slate-900">{viewer.userId}</code>
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => copyPortalUserId(viewer.userId)}
                      aria-label={`Copy portal user ID for ${viewer.name}`}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-800 hover:border-emerald-400 hover:text-emerald-700"
                    >
                      Copy portal user ID
                    </button>
                    <span role="status" className="text-slate-600">
                      {copyFeedback?.userId === viewer.userId ? copyFeedback.message : ""}
                    </span>
                  </div>
                </div>
              )}
              {viewer.checkedAt && (
                <p className="text-xs text-slate-500">
                  Checked {new Date(viewer.checkedAt).toLocaleString()}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {!loading && !viewers.length && (
        <p className="text-sm text-slate-600">
          No workspace members to synchronize.
        </p>
      )}
    </section>
  );
}
