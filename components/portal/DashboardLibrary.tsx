"use client";

import { PortalLink } from "@/components/portal/PortalLink";
import { useDeferredValue, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
import { DashboardCard } from "@/components/portal/DashboardCard";
import { EmptyState } from "@/components/portal/EmptyState";
import {
  DASHBOARD_SEARCH_MAX_LENGTH,
  getDashboardLibraryReportHref,
  readDashboardLibraryState,
  writeDashboardLibraryState,
} from "@/lib/portal/dashboard-library-navigation";
import type { PortalDashboard } from "@/lib/portal/types";
import { getDashboardUsagePool, type UsagePool } from "@/lib/portal/usage-pool";

const DASHBOARDS_PER_PAGE = 6;

export function DashboardLibrary({
  dashboards,
  usageLockedByPool = {},
  adminLibrary,
}: {
  dashboards: PortalDashboard[];
  usageLockedByPool?: Partial<Record<UsagePool, boolean>>;
  adminLibrary?: { viewerCompanyId: string; filterCompanyId: string | null };
}) {
  const searchParams = useSearchParams();
  const [state, setState] = useState(() => readDashboardLibraryState(searchParams));
  const { query } = state;
  const deferredQuery = useDeferredValue(query);

  const tags = [...new Set(["All", ...dashboards.map((dashboard) => dashboard.accessTag)])];
  const tag = tags.includes(state.tag) ? state.tag : "All";
  const normalizedQuery = deferredQuery.trim().toLowerCase();
  const filteredDashboards = dashboards.filter((dashboard) => {
    const matchesTag = tag === "All" || dashboard.accessTag === tag;
    if (!matchesTag) return false;
    if (!normalizedQuery) return true;

    return (
      dashboard.name.toLowerCase().includes(normalizedQuery) ||
      dashboard.description.toLowerCase().includes(normalizedQuery) ||
      dashboard.accessTag.toLowerCase().includes(normalizedQuery)
    );
  });
  const totalPages = Math.max(1, Math.ceil(filteredDashboards.length / DASHBOARDS_PER_PAGE));
  const page = Math.min(state.page, totalPages);
  const paginatedDashboards = filteredDashboards.slice(
    (page - 1) * DASHBOARDS_PER_PAGE,
    page * DASHBOARDS_PER_PAGE,
  );
  const availableCount = filteredDashboards.filter((dashboard) => dashboard.embedUrl &&
    !usageLockedByPool[getDashboardUsagePool(dashboard.accessTag)]).length;
  const unavailableCount = filteredDashboards.length - availableCount;

  const visibleState = { query, tag, page };

  function updateState(next: typeof state) {
    setState(next);
    const url = new URL(window.location.href);
    writeDashboardLibraryState(url.searchParams, next);
    window.history.replaceState(null, "", url);
  }

  // Read the current address when navigation settles. The router's previous
  // search-parameter snapshot can lag behind rapid keystrokes.
  useEffect(() => {
    const next = readDashboardLibraryState(new URL(window.location.href).searchParams);
    setState((current) => current.query === next.query && current.tag === next.tag && current.page === next.page ? current : next);
  }, [searchParams]);

  return (
    <div className="space-y-5">
      <div className="rounded-md border border-slate-200 bg-white p-5">
        <div className="grid gap-4 xl:grid-cols-[1.15fr_0.85fr]">
          <div className="space-y-4">
            <label className="flex items-center gap-3 rounded border border-slate-300 px-4 py-3 text-sm text-slate-600">
              <Search className="h-4 w-4 text-slate-400" />
              <input
                value={query}
                onChange={(event) => updateState({ query: event.target.value, tag, page: 1 })}
                maxLength={DASHBOARD_SEARCH_MAX_LENGTH}
                placeholder="Search dashboards by name, tag, or topic"
                className="w-full bg-transparent outline-none"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              {tags.map((option) => {
                const isActive = option === tag;
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => updateState({ query, tag: option, page: 1 })}
                    className={`rounded px-4 py-2 text-sm font-semibold transition ${
                      isActive ? "bg-slate-950 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    {option}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-md border border-emerald-100 bg-emerald-50 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-emerald-700">Available now</p>
              <p className="mt-2 text-3xl font-semibold text-slate-950">{availableCount}</p>
              <p className="mt-2 text-sm text-slate-700">Dashboards ready to open in this workspace.</p>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-slate-500">Assigned only</p>
              <p className="mt-2 text-3xl font-semibold text-slate-950">{unavailableCount}</p>
              <p className="mt-2 text-sm text-slate-700">Dashboards waiting for access or available hours.</p>
            </div>
          </div>
        </div>
      </div>

      {filteredDashboards.length ? (
        <>
          <section className="space-y-6">
            {paginatedDashboards.some((dashboard) => Boolean(dashboard.embedUrl)) ? (
              <div>
                <div className="mb-4 flex items-end justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-semibold text-slate-950">Assigned dashboards</h3>
                  </div>
                </div>
                <div className="grid gap-5 xl:grid-cols-2">
                  {paginatedDashboards
                    .filter((dashboard) => Boolean(dashboard.embedUrl))
                    .map((dashboard) => (
                      <DashboardCard
                        key={dashboard.id}
                        dashboard={dashboard}
                        usageLocked={usageLockedByPool[getDashboardUsagePool(dashboard.accessTag)]}
                        href={getDashboardLibraryReportHref(dashboard.slug, visibleState, adminLibrary)}
                      />
                    ))}
                </div>
              </div>
            ) : null}

            {paginatedDashboards.some((dashboard) => !dashboard.embedUrl) ? (
              <div className="rounded-md border border-slate-200 bg-white p-5">
                <div className="mb-4 flex items-end justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-semibold text-slate-950">Coming soon</h3>
                    <p className="mt-1 text-sm text-slate-600">
                      A preview of the dashboards headed your way. We will unlock these next so you can start planning and get excited.
                    </p>
                  </div>
                  <PortalLink href="/portal/support/new?issueType=Login%20%2F%20Access" className="rounded border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 transition hover:border-emerald-300 hover:text-emerald-700">
                    Ask about timing
                  </PortalLink>
                </div>
                <div className="grid gap-5 xl:grid-cols-2">
                  {paginatedDashboards
                    .filter((dashboard) => !dashboard.embedUrl)
                    .map((dashboard) => (
                      <DashboardCard
                        key={dashboard.id}
                        dashboard={dashboard}
                      />
                    ))}
                </div>
              </div>
            ) : null}
          </section>

          {totalPages > 1 ? (
            <div className="flex flex-col gap-3 rounded-md border border-slate-200 bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-slate-600">
                Showing {(page - 1) * DASHBOARDS_PER_PAGE + 1}
                {" "}-{" "}
                {Math.min(page * DASHBOARDS_PER_PAGE, filteredDashboards.length)}
                {" "}of {filteredDashboards.length} dashboards
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => updateState({ query, tag, page: page - 1 })}
                  disabled={page === 1}
                  className="rounded border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 transition hover:border-slate-400 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Previous
                </button>
                <span className="rounded-md bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-700">
                  Page {page} of {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => updateState({ query, tag, page: page + 1 })}
                  disabled={page === totalPages}
                  className="rounded border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 transition hover:border-slate-400 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <EmptyState
          icon={Search}
          title="No dashboards match this view"
          description="Try a different keyword or reset the dashboard filter to see the full workspace dashboard list."
        />
      )}
    </div>
  );
}
