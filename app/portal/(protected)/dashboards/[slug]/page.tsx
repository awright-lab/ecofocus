import { Suspense } from "react";
import { getDisplayrGatewayOrigin } from "@/lib/portal/displayr-gateway-config";
import { PortalLink } from "@/components/portal/PortalLink";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, Clock3, ExternalLink, FileWarning, LifeBuoy } from "lucide-react";
import { DisplayrEmbedFrame, DisplayrEmbedLoading } from "@/components/portal/DisplayrEmbedFrame";
import { requirePortalAccess, type PortalAccessContext } from "@/lib/portal/auth";
import { getDashboardLibraryReturn } from "@/lib/portal/dashboard-library-navigation";
import {
  getPortalAnyActiveDashboardConfigBySlug,
  getPortalArticles,
  getPortalCompanies,
  getPortalDashboardForUser,
  getPortalUsageStatus,
} from "@/lib/portal/data";
import { getDisplayrEmbedState } from "@/lib/portal/displayr";
import { buildPortalMetadata } from "@/lib/portal/metadata";
import type { PortalDashboard } from "@/lib/portal/types";
import { getDashboardUsagePool } from "@/lib/portal/usage-pool";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return buildPortalMetadata(
    `Dashboard Viewer - ${slug}`,
    "Private dashboard viewer shell prepared for future Displayr embedding.",
  );
}

export default async function PortalDashboardDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const query = (await searchParams) || {};
  const access = await requirePortalAccess(`/portal/dashboards/${slug}`);
  const isSupportAdmin = access.effectiveRole === "support_admin";
  const selectedCompanyParam = Array.isArray(query.company) ? query.company[0] : query.company;
  const [dashboard, availableCompanies, fallbackCompanyConfig] = await Promise.all([
    getPortalDashboardForUser(access.effectiveUser, slug, access.company.id),
    isSupportAdmin ? getPortalCompanies() : Promise.resolve([]),
    isSupportAdmin && access.company.subscriberType === "internal" && !selectedCompanyParam
      ? getPortalAnyActiveDashboardConfigBySlug(slug)
      : Promise.resolve(null),
  ]);
  const selectedCompany =
    isSupportAdmin && selectedCompanyParam
      ? availableCompanies.find((company) => company.id === selectedCompanyParam) || access.company
      : fallbackCompanyConfig
        ? availableCompanies.find((company) => company.id === fallbackCompanyConfig.companyId) || access.company
      : access.company;
  if (!dashboard) {
    if (access.isPreviewMode) {
      redirect("/portal/home");
    }
    notFound();
  }
  const pool = getDashboardUsagePool(dashboard.accessTag);
  const usage = await getPortalUsageStatus(access.effectiveUser, pool, {
    demoSuite: access.subscription.planName === "Demo Suite",
  });
  const dashboardReturn = getDashboardLibraryReturn(query, isSupportAdmin, selectedCompany.id);

  return (
    <div className="space-y-6">
      <section className="rounded-md border border-slate-200 bg-white p-6">
        <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
          <div className="max-w-2xl">
            <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-emerald-700">Dashboard Viewer</p>
            <h2 className="mt-2 text-2xl font-semibold text-slate-950 sm:text-3xl">{dashboard.name}</h2>
            <p className="mt-3 text-sm leading-7 text-slate-600">{dashboard.description}</p>
            {pool === "demo" && !isSupportAdmin ? (
              <p className="mt-2 text-sm font-medium text-emerald-800">
                {usage.isLocked ? "Demo dashboard" : `Demo hours · ${usage.hoursRemainingDisplay} remaining`}
              </p>
            ) : null}
          </div>
          <div className="flex max-w-xl flex-wrap gap-3 xl:justify-end">
            <PortalLink href={dashboardReturn.href} className="rounded border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700">
              <span className="inline-flex items-center gap-2">
                <ArrowLeft className="h-4 w-4" />
                {dashboardReturn.fromLibrary ? "Back to Dashboard Library" : "Back to Dashboards"}
              </span>
            </PortalLink>
            <PortalLink href={`/portal/support?dashboard=${encodeURIComponent(dashboard.name)}`} className="rounded border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700">
              Need Help
            </PortalLink>
            <PortalLink href={`/portal/support/new?dashboard=${encodeURIComponent(dashboard.name)}&issueType=${encodeURIComponent("Possible Bug")}`} className="rounded bg-slate-950 px-4 py-2 text-sm font-semibold text-white">
              Report an Issue
            </PortalLink>
            <PortalLink
              href="/portal/help/exporting-charts-and-tables"
              className="rounded border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700"
            >
              Export Tips
            </PortalLink>
          </div>
        </div>
      </section>

      <section className="space-y-6">
        <Suspense fallback={
          usage.isLocked
            ? <PausedDashboard usage={usage} />
            : <DisplayrEmbedLoading isSupportAdmin={isSupportAdmin} />
        }>
          <DashboardViewerContent access={access} dashboard={dashboard} selectedCompany={selectedCompany} usage={usage} />
        </Suspense>
      </section>
    </div>
  );
}

async function DashboardViewerContent({ access, dashboard, selectedCompany, usage }: {
  access: PortalAccessContext;
  dashboard: PortalDashboard;
  selectedCompany: PortalAccessContext["company"];
  usage: Awaited<ReturnType<typeof getPortalUsageStatus>>;
}) {
  const isSupportAdmin = access.effectiveRole === "support_admin";
  const trackUsage = !isSupportAdmin && !access.isPreviewMode;
  const embedState = await getDisplayrEmbedState(
    dashboard,
    selectedCompany.id,
    access.effectiveUser.id,
    access.company.id,
    access.company.subscriberType === "internal",
    trackUsage,
  );

  const relatedArticles = getPortalArticles().slice(0, 3);

  return (
    <>
      {usage.isLocked ? (
        <PausedDashboard usage={usage} />
      ) : (
        <DisplayrEmbedFrame
          key={`${access.company.id}:${dashboard.id}`}
          dashboard={dashboard}
          iframeSrc={embedState.iframeSrc}
          renewalOrigin={!access.isPreviewMode && selectedCompany.id === access.company.id && embedState.viewerUsesGateway ? getDisplayrGatewayOrigin() : null}
          usageWorkspaceId={trackUsage ? access.company.id : null}
          usageSessionId={embedState.usageSessionId}
          usagePool={usage.pool}
          isConfigured={embedState.isConfigured}
          isSupportAdmin={isSupportAdmin}
        />
      )}

      <div className="grid gap-6 xl:grid-cols-3">
        {isSupportAdmin ? (
          <div className="rounded-md border border-violet-200 bg-violet-50 p-6">
            <h3 className="text-lg font-semibold text-violet-950">Internal company context</h3>
            <p className="mt-3 text-sm leading-6 text-violet-900">
              You are viewing this dashboard using the <span className="font-semibold">{selectedCompany.name}</span> configuration while signed in as EcoFocus.
            </p>
            <p className="mt-3 text-xs leading-6 text-violet-800">
              Internal support viewing uses the selected company&apos;s dashboard mapping, but it does not post standard client session-minute usage.
            </p>
          </div>
        ) : null}

        <div className="rounded-md border border-slate-200 bg-white p-6">
          <h3 className="text-lg font-semibold text-slate-950">How to use this dashboard</h3>
          <ul className="mt-4 space-y-3 text-sm leading-6 text-slate-600">
            <li>Start with the default view, then apply one segment dimension at a time.</li>
            <li>Capture export context before downloading charts or tables for stakeholder review.</li>
            <li>Use the support actions above if access, export, or interpretation issues block progress.</li>
          </ul>
        </div>

        <div className="rounded-md border border-slate-200 bg-white p-6">
          <h3 className="text-lg font-semibold text-slate-950">Related help articles</h3>
          <div className="mt-4 space-y-3">
            {relatedArticles.map((article) => (
              <PortalLink key={article.id} href={`/portal/help/${article.slug}`} className="block rounded bg-slate-50 p-4 transition hover:bg-slate-100">
                <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">{article.category}</p>
                <p className="mt-2 text-sm font-semibold text-slate-900">{article.title}</p>
                <p className="mt-2 text-sm text-slate-600">{article.summary}</p>
              </PortalLink>
            ))}
          </div>
        </div>

        <div className="rounded-md border border-slate-200 bg-white p-6">
          <h3 className="text-lg font-semibold text-slate-950">{isSupportAdmin ? "Subscription and access" : "Access details"}</h3>
          <p className="mt-3 text-sm leading-6 text-slate-600">
            Access tag: <span className="font-semibold text-slate-900">{dashboard.accessTag}</span>.
            {isSupportAdmin
              ? " This shell is prepared for seat-level grants, embed token exchange, and dashboard-specific support context."
              : usage.pool === "demo" ? " This dashboard uses your workspace’s demo hours."
                : " Your company has licensed access to this dashboard through the EcoFocus portal."}
          </p>
          <div className="mt-4 flex flex-wrap gap-3 text-sm">
            {usage.annualHoursLimit ? (
              <span className="inline-flex items-center gap-2 rounded bg-slate-100 px-3 py-2 font-medium text-slate-700">
                <Clock3 className="h-4 w-4" />
                {usage.pool === "demo" ? `${usage.hoursRemainingDisplay} of demo time remaining`
                  : `${usage.hoursUsedDisplay}/${usage.annualHoursLimit} annual hours used`}
              </span>
            ) : null}
            {isSupportAdmin ? (
              <span className="inline-flex items-center gap-2 rounded bg-violet-50 px-3 py-2 font-medium text-violet-700">
                <FileWarning className="h-4 w-4" />
                Internal support viewing mode
              </span>
            ) : access.isPreviewMode ? (
              <span className="inline-flex items-center gap-2 rounded bg-sky-50 px-3 py-2 font-medium text-sky-700">
                <FileWarning className="h-4 w-4" />
                Read-only member preview
              </span>
            ) : null}
            {isSupportAdmin ? (
              <span className="inline-flex items-center gap-2 rounded bg-emerald-50 px-3 py-2 font-medium text-emerald-700">
                <ExternalLink className="h-4 w-4" />
                {embedState.isConfigured ? "Company dashboard mapping configured" : "Company dashboard mapping required"}
              </span>
            ) : null}
            {isSupportAdmin ? (
              <span className="inline-flex items-center gap-2 rounded bg-amber-50 px-3 py-2 font-medium text-amber-700">
                <FileWarning className="h-4 w-4" />
                {embedState.requiresDisplayrLogin ? "Displayr login required" : "Displayr public-link publish mode"}
              </span>
            ) : null}
            <span className="inline-flex items-center gap-2 rounded bg-sky-50 px-3 py-2 font-medium text-sky-700">
              <LifeBuoy className="h-4 w-4" />
              Dashboard-aware support actions
            </span>
          </div>
          {isSupportAdmin ? (
            <div className="mt-4 rounded-md bg-slate-50 p-4 text-xs text-slate-600">
              Configuration source: <span className="font-semibold text-slate-900">{embedState.configSource}</span>. In production, embeds should come from company-specific private portal configuration storage.
              {" "}Internal support views do not post dashboard session minutes to the standard usage tracker.
              {` Current dashboard company context: ${selectedCompany.name}.`}
            </div>
          ) : access.isPreviewMode ? (
            <div className="mt-4 rounded-md bg-slate-50 p-4 text-xs text-slate-600">
              Support preview mode uses this company&apos;s dashboard and allowance context for rendering, but it does not post viewer-session minutes or consume the company&apos;s tracked hours.
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}

function PausedDashboard({ usage }: { usage: Awaited<ReturnType<typeof getPortalUsageStatus>> }) {
  const isDemo = usage.pool === "demo";
  const message = {
    no_allowance: "Your workspace needs a demo hour allowance from EcoFocus.",
    no_allocation: "Ask your workspace admin to assign demo hours to you.",
    outside_period: "This dashboard is outside the current demo allowance period.",
    unavailable: "We couldn’t verify the demo hour balance. Try reopening the dashboard shortly.",
    demo_suite: "Your workspace has access to Demo dashboards. Ask EcoFocus about licensed dashboard access.",
    exhausted: isDemo ? "The demo hours available for this dashboard have been used."
      : usage.allocation ? `You’ve used your ${usage.annualHoursLimit} allocated dashboard hours.`
        : `This company has reached its ${usage.annualHoursLimit}-hour dashboard allowance.`,
  }[usage.lockReason ?? "exhausted"];
  return (
    <div className="rounded-md border border-amber-200 bg-amber-50 p-8">
      <div className="flex items-center gap-3 text-amber-900">
        <div className="flex h-12 w-12 items-center justify-center rounded-md bg-white">
          <Clock3 className="h-5 w-5" />
        </div>
        <div>
          <h3 className="text-xl font-semibold">{isDemo ? "Demo dashboard access paused" : "Dashboard access paused"}</h3>
          <p className="mt-1 text-sm text-amber-800">{message}</p>
        </div>
      </div>
      {!isDemo && usage.lockReason === "exhausted" ? (
        <p className="mt-4 text-sm leading-6 text-amber-900">
          Contact EcoFocus Support to review your allowance or request additional hours.
        </p>
      ) : null}
    </div>
  );
}
