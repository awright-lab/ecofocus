"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function TeamInviteForm({
  canManage,
  companyId,
  readOnly = false,
  seatsAvailable,
  subscriberType,
}: {
  canManage: boolean;
  companyId?: string;
  readOnly?: boolean;
  seatsAvailable: number;
  subscriberType: "brand" | "agency" | "internal";
}) {
  const router = useRouter();
  const canSubmit = canManage && !readOnly && (Boolean(companyId) || seatsAvailable > 0);
  const defaultRole = subscriberType === "agency" ? "agency_user" : "client_user";
  const [form, setForm] = useState({
    name: "",
    email: "",
    role: defaultRole,
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [emailStatus, setEmailStatus] = useState<"sent" | "manual" | null>(null);
  const [emailWarning, setEmailWarning] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || isSubmitting) return;

    setIsSubmitting(true);
    setError(null);
    setSuccess(null);
    setInviteUrl(null);
    setCopied(false);
    setEmailStatus(null);
    setEmailWarning(null);

    try {
      const response = await fetch("/api/portal/team/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, companyId }),
      });

      const data = (await response.json()) as {
        assigned?: boolean;
        error?: string;
        email?: string;
        inviteUrl?: string;
        emailSent?: boolean;
        emailWarning?: string | null;
      };
      if (!response.ok) {
        setError(data.error || "We couldn't create the invite.");
        setIsSubmitting(false);
        return;
      }

      setSuccess(
        data.assigned
          ? `${data.email} has access to this workspace.`
          : data.emailSent
          ? `Invite created and access email sent to ${data.email || form.email}.`
          : `Invite prepared for ${data.email || form.email}.`,
      );
      setInviteUrl(data.inviteUrl || null);
      setEmailStatus(data.emailSent ? "sent" : "manual");
      setEmailWarning(data.emailWarning || null);
      setForm({ name: "", email: "", role: defaultRole });
      setIsSubmitting(false);
      router.refresh();
    } catch {
      setError("We couldn't create the invite.");
      setIsSubmitting(false);
    }
  }

  async function copyInviteUrl() {
    if (readOnly || !inviteUrl) return;

    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const fieldClassName = "mt-1 block min-h-10 w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-tealbrand-700 disabled:cursor-not-allowed disabled:bg-slate-100";

  return (
    <form onSubmit={onSubmit} className="mt-5 grid gap-4">
      <label className="block text-sm font-medium text-slate-800">
        Full name
        <input
          autoComplete="name"
          value={form.name}
          onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
          required
          disabled={!canSubmit}
          className={fieldClassName}
        />
      </label>
      <label className="block text-sm font-medium text-slate-800">
        Work email
        <input
          autoComplete="email"
          value={form.email}
          onChange={(event) => setForm((current) => ({ ...current, email: event.target.value }))}
          type="email"
          required
          disabled={!canSubmit}
          className={fieldClassName}
        />
      </label>
      <label className="block text-sm font-medium text-slate-800">
        Workspace role
        <select
          value={form.role}
          onChange={(event) => setForm((current) => ({ ...current, role: event.target.value }))}
          disabled={!canSubmit}
          className={fieldClassName}
        >
          {subscriberType === "agency" ? (
            <>
              <option value="agency_user">Agency user</option>
              <option value="agency_admin">Agency admin</option>
            </>
          ) : (
            <>
              <option value="client_user">Client user</option>
              <option value="client_admin">Client admin</option>
            </>
          )}
        </select>
      </label>
      <button
        type="submit"
        disabled={!canSubmit || isSubmitting}
        className="min-h-10 justify-self-start rounded bg-emerald-800 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tealbrand-700 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isSubmitting ? "Adding user…" : companyId ? "Add user" : "Prepare team invite"}
      </button>
      {!canManage ? <p className="text-xs text-slate-500">Only workspace admins and EcoFocus support admins can add teammates.</p> : null}
      {canManage && seatsAvailable <= 0 ? <p className="text-xs text-amber-700">All purchased seats are currently assigned. Increase the seat count before inviting another teammate.</p> : null}
      {!readOnly && success ? <p role="status" className="text-sm font-medium text-emerald-800">{success}</p> : null}
      {!readOnly && error ? <p role="alert" className="text-sm font-medium text-rose-700">{error}</p> : null}
      {!readOnly && inviteUrl ? (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 p-4">
          <p className="text-sm font-medium text-emerald-900">Invite link ready</p>
          <p className="mt-1 text-xs leading-5 text-emerald-800">
            {emailStatus === "sent"
              ? "An access email was sent automatically. You can still copy this password-setup link if you want to resend it manually."
              : "Automatic email delivery was not confirmed, so you can copy this password-setup link and send it to your teammate manually."}
          </p>
          <div className="mt-3 rounded bg-white px-3 py-2 text-xs text-slate-700 break-all">{inviteUrl}</div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={copyInviteUrl}
              className="rounded border border-emerald-300 px-3 py-2 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100"
            >
              {copied ? "Copied" : "Copy setup link"}
            </button>
            <span className="text-xs text-emerald-800">Teammates will create a password first, then activate their seat the first time they sign in.</span>
          </div>
          {emailWarning ? <p className="mt-3 text-xs text-amber-800">Automatic invite email note: {emailWarning}</p> : null}
        </div>
      ) : null}
    </form>
  );
}
