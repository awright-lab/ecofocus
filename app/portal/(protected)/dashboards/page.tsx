import { DashboardLibrary } from "@/components/portal/DashboardLibrary";
import { EmptyState } from "@/components/portal/EmptyState";
import { SectionHeader } from "@/components/portal/SectionHeader";
import { requirePortalAccess } from "@/lib/portal/auth";
import {
  getPortalActiveDashboardConfigs,
  getPortalDashboardConfigsByCompany,
  getPortalDashboardsForUser,
  getPortalUsageStatus,
} from "@/lib/portal/data";
import { buildPortalMetadata } from "@/lib/portal/metadata";
import { LayoutDashboard } from "lucide-react";
import { getDashboardUsagePool } from "@/lib/portal/usage-pool";

export const metadata = buildPortalMetadata(
  "Dashboards",
  "Licensed dashboard list for the private EcoFocus portal.",
);

export default async function PortalDashboardsPage() {
  const access = await requirePortalAccess("/portal/dashboards");
  const demoSuite = access.subscription.planName === "Demo Suite";
  const [baseDashboards, rawConfigs, licensedUsage] = await Promise.all([
    getPortalDashboardsForUser(access.effectiveUser, access.company.id),
    access.effectiveUser.role === "support_admin" && access.company.subscriberType === "internal"
      ? getPortalActiveDashboardConfigs()
      : getPortalDashboardConfigsByCompany(access.company.id),
    getPortalUsageStatus(access.effectiveUser, "licensed", { demoSuite }),
  ]);
  const hasDemoReports = baseDashboards.some((dashboard) => getDashboardUsagePool(dashboard.accessTag) === "demo");
  const demoUsage = hasDemoReports || demoSuite ? await getPortalUsageStatus(access.effectiveUser, "demo") : null;
  const usageBalances = [licensedUsage.annualHoursLimit ? licensedUsage : null, demoUsage].filter((usage) => usage !== null);
  const activeWorkspaceConfigs =
    access.effectiveUser.role === "support_admin" && access.company.subscriberType === "internal"
      ? rawConfigs.filter((config) => !config.isHidden)
      : rawConfigs.filter((config) => config.isActive && !config.isHidden);
  const activeWorkspaceConfigsBySlug = new Map(
    activeWorkspaceConfigs.map((config) => [config.dashboardSlug, config]),
  );
  const dashboards = baseDashboards.map((dashboard) => ({
    ...dashboard,
    embedUrl: activeWorkspaceConfigsBySlug.get(dashboard.slug)?.displayrEmbedUrl || dashboard.embedUrl,
  }));
  return (
    <div className="space-y-6">
      <section className="rounded-md border border-slate-200 bg-white p-6">
        <SectionHeader
          eyebrow="Dashboards"
          title="Your dashboard access"
          description={
            access.isPreviewMode
              ? "This read-only preview shows the dashboards and allowance messaging a workspace member would see."
              : "Open the dashboards assigned to your workspace and check how many hours remain this period."
          }
        />
        {usageBalances.length ? (
          <div className="mt-6 grid gap-3 lg:grid-cols-2">
            {usageBalances.map((usage) => (
              <div key={usage.pool} className="rounded-md bg-slate-50 p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      {usage.allocation ? "Your" : "Company"} {usage.pool === "demo" ? "demo hours" : "licensed hours"}
                    </p>
                    <p className="mt-1 text-sm text-slate-600">
                      {usage.annualHoursLimit && usage.lockReason !== "no_allocation" && usage.lockReason !== "unavailable"
                        ? `${usage.hoursUsedDisplay} of ${usage.annualHoursLimit} hours used. ${usage.hoursRemainingDisplay} remaining.`
                        : "Ask your workspace admin about available demo hours."}
                    </p>
                  </div>
                  <span className={`rounded-sm px-2 py-0.5 text-xs font-semibold ${usage.isLocked ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}`}>
                    {usage.isLocked ? "Access paused" : `${usage.utilizationPct}% used`}
                  </span>
                </div>
                <div className="mt-4 h-2.5 overflow-hidden rounded-full bg-slate-200">
                  <div className={`h-full rounded-full ${usage.isLocked ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${usage.utilizationPct}%` }} />
                </div>
                {usage.pool === "licensed" ? (
                  <p className="mt-3 text-xs text-slate-500">
                    Contact EcoFocus Support for additional hours or a usage review.
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </section>

      {dashboards.length ? (
        <DashboardLibrary key={access.company.id} dashboards={dashboards} usageLockedByPool={{
          licensed: licensedUsage.isLocked, demo: demoUsage?.isLocked ?? false,
        }} />
      ) : (
        <EmptyState
          icon={LayoutDashboard}
          title="No dashboards assigned"
          description="Assign a company entitlement or seat-based dashboard grant to populate this view."
        />
      )}
    </div>
  );
}
