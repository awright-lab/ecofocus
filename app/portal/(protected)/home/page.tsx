import { PortalLink } from "@/components/portal/PortalLink";
import { ArrowRight } from "lucide-react";
import { DashboardCard } from "@/components/portal/DashboardCard";
import { PriorityBadge } from "@/components/portal/PriorityBadge";
import { TicketStatusBadge } from "@/components/portal/TicketStatusBadge";
import { requirePortalAccess } from "@/lib/portal/auth";
import {
  getPortalArticles,
  getPortalActiveDashboardConfigs,
  getPortalDashboardConfigsByCompany,
  getPortalDashboardsForUser,
  getPortalTicketsForUser,
  getPortalUnreadTicketIds,
  getPortalUsageLogsForAdmin,
  getPortalUsageStatus,
} from "@/lib/portal/data";
import { buildPortalMetadata } from "@/lib/portal/metadata";
import { formatDate, formatDateTime } from "@/lib/utils";
import { getDashboardUsagePool } from "@/lib/portal/usage-pool";

export const metadata = buildPortalMetadata(
  "Portal Home",
  "Private portal landing page for dashboard access, support activity, and account actions.",
);

export default async function PortalHomePage() {
  const access = await requirePortalAccess("/portal/home");
  const demoSuite = access.subscription.planName === "Demo Suite";
  const [baseDashboards, rawConfigs, tickets, licensedUsage, unreadTicketIds] = await Promise.all([
    getPortalDashboardsForUser(access.effectiveUser, access.company.id),
    access.effectiveUser.role === "support_admin" && access.company.subscriberType === "internal"
      ? getPortalActiveDashboardConfigs()
      : getPortalDashboardConfigsByCompany(access.company.id),
    getPortalTicketsForUser(access.effectiveUser, { readOnly: access.isPreviewMode }),
    getPortalUsageStatus(access.effectiveUser, "licensed", { demoSuite }),
    getPortalUnreadTicketIds(access.effectiveUser, access.company.id),
  ]);
  const activeWorkspaceConfigs =
    access.effectiveUser.role === "support_admin" && access.company.subscriberType === "internal"
      ? rawConfigs.filter((config) => !config.isHidden)
      : rawConfigs.filter((config) => config.isActive && !config.isHidden);
  const activeWorkspaceConfigsBySlug = new Map(
    activeWorkspaceConfigs.map((config) => [config.dashboardSlug, config]),
  );
  const allDashboards = baseDashboards.map((dashboard) => ({
    ...dashboard,
    embedUrl: activeWorkspaceConfigsBySlug.get(dashboard.slug)?.displayrEmbedUrl || dashboard.embedUrl,
  }));
  const dashboards = allDashboards.filter((dashboard) => Boolean(dashboard.embedUrl)).slice(0, 3);
  const limitedTickets = tickets.slice(0, 3);
  const articles = getPortalArticles().slice(0, 3);
  const demoUsage = demoSuite || baseDashboards.some((dashboard) => getDashboardUsagePool(dashboard.accessTag) === "demo")
    ? await getPortalUsageStatus(access.effectiveUser, "demo") : null;
  const usage = demoSuite && demoUsage ? demoUsage : licensedUsage;
  const isUsageLocked = (accessTag: string) => getDashboardUsagePool(accessTag) === "demo"
    ? Boolean(demoUsage?.isLocked) : licensedUsage.isLocked;
  const availableDashboardCount = allDashboards.filter((dashboard) => dashboard.embedUrl && !isUsageLocked(dashboard.accessTag)).length;
  const unavailableDashboardCount = allDashboards.length - availableDashboardCount;
  const openTickets = tickets.filter((ticket) => ticket.status !== "completed" && ticket.status !== "archived");
  const openTicketCount = openTickets.length;
  const openTicketSummary = openTickets.some((ticket) => ticket.status === "waiting_on_client")
    ? "Waiting on you"
    : openTickets.some((ticket) => ticket.status === "open")
      ? "Awaiting review"
      : openTickets.some((ticket) => ticket.status === "in_progress")
        ? "In progress"
        : "No open requests";
  const isClientUser = access.effectiveRole === "client_user" || access.effectiveRole === "agency_user";
  const hasUserAllocation = Boolean(isClientUser && usage.allocation && usage.annualHoursLimit);
  const usageLimitValue = isClientUser ? (hasUserAllocation ? usage.annualHoursLimit : null) : usage.annualHoursLimit;
  const isUsageNearLimit = Boolean(usageLimitValue && usage.utilizationPct >= 85);

  if (access.effectiveRole === "support_admin") {
    const recentOperationalEvents = (
      await getPortalUsageLogsForAdmin({
        limit: 8,
      })
    )
      .filter((log) => log.eventType !== "viewer_session")
      .slice(0, 3);
    const queueMetrics = [
      { label: "Open tickets", value: tickets.filter((ticket) => ticket.status === "open").length },
      { label: "Urgent tickets", value: tickets.filter((ticket) => ticket.priority === "urgent").length },
      { label: "Unassigned tickets", value: tickets.filter((ticket) => !ticket.ownerId).length },
    ];

    return (
      <div className="space-y-5">
        <section className="rounded-md border border-slate-200 bg-white">
          <div className="flex flex-wrap items-end justify-between gap-4 px-5 py-5 sm:px-6">
            <div>
              <h1 className="text-3xl font-semibold tracking-tight text-emerald-950">Admin overview</h1>
              <p className="mt-1.5 text-sm text-slate-600">Welcome back, {access.user.name.split(" ")[0]}.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <PortalLink href="/portal/admin/support" className="rounded border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-emerald-700">
                View support queue
              </PortalLink>
              <PortalLink href="/portal/admin/workspaces" className="rounded bg-emerald-800 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-950 focus-visible:outline-emerald-700">
                Manage workspaces
              </PortalLink>
            </div>
          </div>
          <dl className="grid divide-y divide-slate-200 border-t border-slate-200 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            {queueMetrics.map(({ label, value }) => (
              <div key={label} className="flex items-baseline justify-between gap-3 px-5 py-4 sm:block sm:px-6">
                <dt className="text-sm font-medium text-slate-600">{label}</dt>
                <dd className="text-2xl font-semibold tabular-nums text-emerald-950 sm:mt-1">{value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <div className="grid items-start gap-5 xl:grid-cols-[1.15fr_0.85fr]">
          <section className="rounded-md border border-slate-200 bg-white">
            <h2 className="border-b border-slate-200 px-5 py-4 text-lg font-semibold text-emerald-950 sm:px-6">Recent support activity</h2>
            {limitedTickets.length ? (
              <ul className="divide-y divide-slate-200">
                {limitedTickets.map((ticket) => (
                  <li key={ticket.id}>
                    <PortalLink href={`/portal/support/tickets/${ticket.id}`} className="block px-5 py-4 hover:bg-emerald-50/50 focus-visible:outline-emerald-700 sm:px-6">
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                        <h3 className="text-sm font-semibold text-emerald-950">{ticket.subject}</h3>
                        <div className="flex flex-wrap items-center gap-2">
                          <TicketStatusBadge status={ticket.status} />
                          <PriorityBadge priority={ticket.priority} />
                        </div>
                      </div>
                      <div className="mt-1.5 flex flex-wrap justify-between gap-x-3 gap-y-1 text-sm text-slate-600">
                        <span>{ticket.dashboardName}</span>
                        <span>Updated {formatDate(ticket.updatedAt)}</span>
                      </div>
                    </PortalLink>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-5 text-sm text-slate-600 sm:px-6">No support tickets are active right now.</p>
            )}
          </section>

          <section className="rounded-md border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4 sm:px-6">
              <h2 className="text-lg font-semibold text-emerald-950">Recent audit events</h2>
              <PortalLink href="/portal/admin/library" className="rounded text-sm font-semibold text-emerald-800 hover:underline focus-visible:outline-emerald-700">
                Dashboard library
              </PortalLink>
            </div>
            {recentOperationalEvents.length ? (
              <ul className="divide-y divide-slate-200">
                {recentOperationalEvents.map((event) => (
                  <li key={event.id} className="px-5 py-4 sm:px-6">
                    <p className="text-sm font-semibold text-emerald-950">{event.dashboardName}</p>
                    <p className="mt-1 text-sm text-slate-600">{event.notes || event.eventType.replaceAll("_", " ")}</p>
                    <p className="mt-1 text-xs text-slate-600">{formatDateTime(event.eventAt)}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-5 text-sm text-slate-600 sm:px-6">No recent operational events were recorded yet.</p>
            )}
          </section>
        </div>
      </div>
    );
  }

  const clientMetrics = [
    {
      label: "Dashboards ready to open",
      value: availableDashboardCount,
      detail: unavailableDashboardCount
        ? `${unavailableDashboardCount}${availableDashboardCount ? " other" : ""} ${unavailableDashboardCount === 1 ? "dashboard unavailable" : "dashboards unavailable"}`
        : null,
    },
    { label: "Open requests", value: openTicketCount, detail: openTicketSummary },
    {
      label: demoSuite ? "Demo hours remaining" : "Licensed hours remaining",
      value: usageLimitValue ? usage.hoursRemainingDisplay || "0 hours" : isClientUser ? "Not assigned" : "Included",
      detail: usageLimitValue ? "This period" : isClientUser ? "Ask your admin" : "Plan access",
      warning: isUsageNearLimit,
    },
  ];

  return (
    <div className="space-y-5">
      <section className="rounded-md border border-slate-200 bg-white">
        <div className="flex flex-wrap items-end justify-between gap-4 px-5 py-5 sm:px-6">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight text-emerald-950">{access.company.name} overview</h1>
            <p className="mt-1.5 text-sm text-slate-600">
              {access.isPreviewMode ? "Read-only workspace preview." : `Welcome back, ${access.user.name.split(" ")[0]}.`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PortalLink href="/portal/support/new" className="rounded border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-emerald-700">
              Start support request
            </PortalLink>
            <PortalLink href="/portal/dashboards" className="rounded bg-emerald-800 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-950 focus-visible:outline-emerald-700">
              Open dashboards
            </PortalLink>
          </div>
        </div>
        <dl className="grid divide-y divide-slate-200 border-t border-slate-200 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {clientMetrics.map(({ label, value, detail, warning }) => (
            <div key={label} className="px-5 py-4 sm:px-6">
              <dt className="text-sm font-medium text-slate-600">{label}</dt>
              <dd className={`mt-1 text-2xl font-semibold tabular-nums ${warning ? "text-rose-800" : "text-emerald-950"}`}>{value}</dd>
              {detail ? <dd className="mt-1 text-xs text-slate-600">{detail}</dd> : null}
            </div>
          ))}
        </dl>
      </section>

      <div className="grid items-start gap-5 xl:grid-cols-[1.25fr_0.75fr]">
        <div className="space-y-5">
          <section className="rounded-md border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4 sm:px-6">
              <h2 className="text-lg font-semibold text-emerald-950">Your dashboards</h2>
              <PortalLink href="/portal/dashboards" className="rounded text-sm font-semibold text-emerald-800 hover:underline focus-visible:outline-emerald-700">
                View all dashboards
              </PortalLink>
            </div>
            {dashboards.length ? (
              <div className="grid gap-4 p-5 sm:px-6 xl:grid-cols-2">
                {dashboards.map((dashboard) => (
                  <DashboardCard key={dashboard.id} dashboard={dashboard} usageLocked={isUsageLocked(dashboard.accessTag)} />
                ))}
              </div>
            ) : (
              <p className="px-5 py-5 text-sm text-slate-600 sm:px-6">No dashboards are ready to open.</p>
            )}
          </section>

          <section className="rounded-md border border-slate-200 bg-white">
            <h2 className="border-b border-slate-200 px-5 py-4 text-lg font-semibold text-emerald-950 sm:px-6">Popular help articles</h2>
            <ul className="divide-y divide-slate-200">
              {articles.map((article) => (
                <li key={article.id}>
                  <PortalLink href={`/portal/help/${article.slug}`} className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-emerald-50/50 focus-visible:outline-emerald-700 sm:px-6">
                    <div>
                      <p className="text-xs font-medium text-slate-600">{article.category}</p>
                      <h3 className="mt-1 text-sm font-semibold text-emerald-950">{article.title}</h3>
                      <p className="mt-1 text-sm leading-5 text-slate-600">{article.summary}</p>
                    </div>
                    <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-emerald-800" />
                  </PortalLink>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <section className="rounded-md border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4 sm:px-6">
            <h2 className="text-lg font-semibold text-emerald-950">Recent request updates</h2>
            <PortalLink href="/portal/support/tickets" className="rounded text-sm font-semibold text-emerald-800 hover:underline focus-visible:outline-emerald-700">
              View requests
            </PortalLink>
          </div>
          {limitedTickets.length ? (
            <ul className="divide-y divide-slate-200">
              {limitedTickets.map((ticket) => (
                <li key={ticket.id}>
                  <PortalLink href={`/portal/support/tickets/${ticket.id}`} className="block px-5 py-4 hover:bg-emerald-50/50 focus-visible:outline-emerald-700 sm:px-6">
                    <h3 className="text-sm font-semibold text-emerald-950">{ticket.subject}</h3>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <TicketStatusBadge status={ticket.status} />
                      <PriorityBadge priority={ticket.priority} />
                      {unreadTicketIds.has(ticket.id) ? (
                        <span className="rounded bg-rose-50 px-2 py-1 text-xs font-semibold text-rose-800">New update</span>
                      ) : null}
                    </div>
                    <p className="mt-2 text-sm text-slate-600">{ticket.dashboardName}</p>
                    <div className="mt-1 flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-slate-600">
                      <span>{ticket.issueType}</span>
                      <span>Updated {formatDate(ticket.updatedAt)}</span>
                    </div>
                  </PortalLink>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-5 py-4 text-sm text-slate-600 sm:px-6">No recent support requests.</p>
          )}
          <p className="border-t border-slate-200 px-5 py-4 text-sm text-slate-600 sm:px-6">
            Find help in the <PortalLink href="/portal/support" className="rounded font-semibold text-emerald-800 hover:underline focus-visible:outline-emerald-700">support center</PortalLink>.
          </p>
        </section>
      </div>
    </div>
  );
}
