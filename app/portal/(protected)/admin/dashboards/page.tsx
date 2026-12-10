import Link from "next/link";
import { AdminDashboardManagementCard } from "@/components/portal/AdminDashboardManagementCard";
import { AdminWorkspacePicker } from "@/components/portal/AdminWorkspacePicker";
import { RoleGuard } from "@/components/portal/RoleGuard";
import { SectionHeader } from "@/components/portal/SectionHeader";
import {
  getPortalCompanies,
  getPortalDashboardCatalog,
  isPortalDashboardCatalogStorageReady,
  getPortalActiveDashboardConfigs,
  getPortalDashboardConfigsByCompany,
} from "@/lib/portal/data";
import { buildPortalMetadata } from "@/lib/portal/metadata";

export const metadata = buildPortalMetadata(
  "Dashboard Access Admin",
  "Internal dashboard access management for company-specific Displayr URLs.",
);

export default async function AdminDashboardsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = (await searchParams) || {};
  const selectedCompanyParam = Array.isArray(params.company) ? params.company[0] : params.company;

  return (
    <RoleGuard role="support_admin" redirectTarget="/portal/admin/dashboards">
      {async (access) => {
        const companies = await getPortalCompanies();
        const selectedCompanyId = selectedCompanyParam || access.company.id || companies[0]?.id || "";
        const selectedCompany = companies.find((company) => company.id === selectedCompanyId) || null;
        const dashboardCatalog = await getPortalDashboardCatalog();
        const isCatalogStorageReady = await isPortalDashboardCatalogStorageReady();
        const activeDashboardConfigs = await getPortalActiveDashboardConfigs();
        const activeConfigsBySlug = new Map(
          activeDashboardConfigs.map((config) => [config.dashboardSlug, config]),
        );
        const selectedCompanyDashboardConfigs = selectedCompanyId
          ? await getPortalDashboardConfigsByCompany(selectedCompanyId)
          : [];

        const companyDashboardEditorItems = dashboardCatalog.map((dashboard) => {
          const config = selectedCompanyDashboardConfigs.find((item) => item.dashboardSlug === dashboard.slug);
          return {
            slug: dashboard.slug,
            name: dashboard.name,
            description: dashboard.description,
            accessTag: dashboard.accessTag,
            embedAccess: dashboard.embedAccess,
            availableToAll: dashboard.availableToAll ?? false,
            isActive: config?.isActive ?? false,
            isHidden: config?.isHidden ?? false,
            displayrEmbedUrl:
              config?.displayrEmbedUrl ??
              (dashboard.availableToAll ? activeConfigsBySlug.get(dashboard.slug)?.displayrEmbedUrl ?? "" : ""),
            notes: config?.notes ?? "",
          };
        });
        const visibleDashboardEditorItems =
          selectedCompany?.subscriberType === "internal"
            ? companyDashboardEditorItems
            : companyDashboardEditorItems.filter((item) => item.availableToAll || (item.isActive && item.displayrEmbedUrl));

        const configuredCount = companyDashboardEditorItems.filter((item) => item.isActive && item.displayrEmbedUrl).length;
        const workspaceOptions = companies.map((company) => ({
          id: company.id,
          name: company.name,
          subtitle: company.id === access.company.id ? "EcoFocus internal workspace" : "Client workspace",
        }));

        return (
          <div className="space-y-6">
            <section className="rounded-2xl border border-emerald-950/10 bg-white p-5 sm:p-7">
              <SectionHeader
                title="Dashboard access"
                description={selectedCompany ? `${configuredCount} dashboards configured for ${selectedCompany.name}.` : "Choose a workspace to manage dashboard access."}
                actions={selectedCompany?.subscriberType !== "internal" && selectedCompany ? (
                  <Link
                    href={`/portal/admin/workspaces?company=${encodeURIComponent(selectedCompany.id)}`}
                    className="rounded-xl border border-emerald-900/20 px-4 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-50"
                  >
                    Back to company workspace
                  </Link>
                ) : null}
              />
              <div className="mt-5">
                <AdminWorkspacePicker compact companies={workspaceOptions} selectedCompanyId={selectedCompanyId} />
              </div>
            </section>

            <section>
              {selectedCompany ? (
                <AdminDashboardManagementCard
                  companyId={selectedCompany.id}
                  companyName={selectedCompany.name}
                  companies={companies.map((company) => ({
                    id: company.id,
                    name: company.name,
                  }))}
                  dashboards={visibleDashboardEditorItems}
                  storageReady={isCatalogStorageReady}
                />
              ) : (
                <div className="rounded-[32px] border border-slate-200 bg-white p-6 text-sm text-slate-600">
                  No client companies are available yet.
                </div>
              )}
            </section>
          </div>
        );
      }}
    </RoleGuard>
  );
}
