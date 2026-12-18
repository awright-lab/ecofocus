import { ArrowRight, Clock3, LockKeyhole, LockKeyholeOpen } from "lucide-react";
import type { PortalDashboard } from "@/lib/portal/types";
import { PortalLink, PortalLinkIcon } from "./PortalLink";
import { getDashboardUsagePool } from "@/lib/portal/usage-pool";

export function DashboardCard({
  dashboard,
  usageLocked = false,
  href,
}: {
  dashboard: PortalDashboard;
  usageLocked?: boolean;
  href?: string;
}) {
  const hasConfiguredAccess = Boolean(dashboard.embedUrl);
  const paused = hasConfiguredAccess && usageLocked;
  const isDemo = getDashboardUsagePool(dashboard.accessTag) === "demo";

  return (
    <article className="rounded-md border border-slate-200 bg-white p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <span className="inline-flex rounded-sm bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">
            {dashboard.accessTag}
          </span>
          <h3 className="mt-3 text-lg font-semibold text-slate-900">{dashboard.name}</h3>
        </div>
        <div
          className={`rounded-md p-3 ${
            hasConfiguredAccess && !paused
              ? "bg-emerald-50 text-emerald-700"
              : "bg-slate-100 text-slate-500"
          }`}
        >
          {hasConfiguredAccess && !paused ? <LockKeyholeOpen className="h-4 w-4" /> : <LockKeyhole className="h-4 w-4" />}
        </div>
      </div>
      <p className="mt-3 text-sm leading-6 text-slate-600">{dashboard.description}</p>
      {paused ? (
        <div className="mt-5 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <div className="flex items-center gap-2 font-semibold">
            <Clock3 className="h-4 w-4" />
            {isDemo ? "Demo hours unavailable" : "Licensed dashboard access paused"}
          </div>
          <p className="mt-1 text-xs text-amber-800">Ask your workspace admin about the available hours for this dashboard.</p>
        </div>
      ) : hasConfiguredAccess ? (
        <PortalLink
          href={href || `/portal/dashboards/${dashboard.slug}`}
          className="mt-5 inline-flex items-center gap-2 rounded bg-slate-950 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800"
        >
          <span>Open Dashboard</span>
          <PortalLinkIcon>
            <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </PortalLinkIcon>
        </PortalLink>
      ) : (
        <div className="mt-5">
          <span className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-slate-100 px-4 py-2.5 text-sm font-semibold text-slate-500">
            Coming soon
          </span>
          <p className="mt-2 text-xs text-slate-500">
            You are on the list for this dashboard. We will unlock it for your team soon.
          </p>
        </div>
      )}
    </article>
  );
}
