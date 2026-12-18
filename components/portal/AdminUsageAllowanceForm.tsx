"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { UsagePool } from "@/lib/portal/usage-pool";

export function AdminUsageAllowanceForm({
  companyId,
  usagePool = "licensed",
  annualHoursLimit,
  hoursUsed,
  periodStart,
  periodEnd,
}: {
  companyId: string;
  usagePool?: UsagePool;
  annualHoursLimit: number;
  hoursUsed: number;
  periodStart?: string | null;
  periodEnd?: string | null;
}) {
  const router = useRouter();
  const [form, setForm] = useState({
    annualHoursLimit: String(annualHoursLimit),
    hoursUsed: String(hoursUsed),
    periodStart: periodStart || "",
    periodEnd: periodEnd || "",
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const hasPeriodStart = Boolean(form.periodStart);
  const hasPeriodEnd = Boolean(form.periodEnd);
  const hasAllowanceWindow = hasPeriodStart && hasPeriodEnd;

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      const response = await fetch("/api/portal/usage/allowance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId,
          usagePool,
          annualHoursLimit: Number(form.annualHoursLimit),
          hoursUsed: Number(form.hoursUsed),
          periodStart: form.periodStart,
          periodEnd: form.periodEnd,
        }),
      });

      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(data.error || "We couldn't update the allowance right now.");
        setIsSubmitting(false);
        return;
      }

      setSuccess(usagePool === "demo" ? "Demo allowance updated." : "Licensed allowance updated.");
      setIsSubmitting(false);
      router.refresh();
    } catch {
      setError("We couldn't update the allowance right now.");
      setIsSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <label className="block">
          <span className="mb-2 block text-sm font-medium text-slate-800">{usagePool === "demo" ? "Demo hours" : "Annual hours"}</span>
          <input
            type="number"
            min={0}
            step={1}
            required
            value={form.annualHoursLimit}
            onChange={(event) => setForm((current) => ({ ...current, annualHoursLimit: event.target.value }))}
            className="w-full rounded border border-slate-300 px-4 py-3 text-sm outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100"
          />
        </label>
        <label className="block">
          <span className="mb-2 block text-sm font-medium text-slate-800">Starting hours used</span>
          <input
            type="number"
            min={0}
            step={1}
            required
            value={form.hoursUsed}
            onChange={(event) => setForm((current) => ({ ...current, hoursUsed: event.target.value }))}
            className="w-full rounded border border-slate-300 px-4 py-3 text-sm outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100"
          />
          <span className="mt-1 block text-xs text-slate-500">Hours used outside the portal, before logged sessions are added.</span>
        </label>
        <label className="block">
          <span className="mb-2 block text-sm font-medium text-slate-800">Period start</span>
          <input
            type="date"
            value={form.periodStart}
            onChange={(event) => setForm((current) => ({ ...current, periodStart: event.target.value }))}
            className="w-full rounded border border-slate-300 px-4 py-3 text-sm outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100"
          />
        </label>
        <label className="block">
          <span className="mb-2 block text-sm font-medium text-slate-800">Period end</span>
          <input
            type="date"
            value={form.periodEnd}
            onChange={(event) => setForm((current) => ({ ...current, periodEnd: event.target.value }))}
            className="w-full rounded border border-slate-300 px-4 py-3 text-sm outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100"
          />
        </label>
      </div>

      {!hasPeriodStart && !hasPeriodEnd ? (
        <p className="text-xs text-slate-500">
          Leave both dates blank to use an allowance with no set window.
        </p>
      ) : !hasAllowanceWindow ? (
        <p className="text-xs text-rose-600">Provide both a period start and end date to save an allowance window.</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={isSubmitting || hasPeriodStart !== hasPeriodEnd}
          className="rounded bg-slate-950 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? "Saving..." : usagePool === "demo" ? "Save demo allowance" : "Save licensed allowance"}
        </button>
        {success ? <p className="text-xs font-medium text-emerald-700">{success}</p> : null}
        {error ? <p className="text-xs font-medium text-rose-600">{error}</p> : null}
      </div>
    </form>
  );
}
