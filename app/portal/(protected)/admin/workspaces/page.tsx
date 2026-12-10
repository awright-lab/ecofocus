import Link from "next/link";
import { ArrowUpRight, LayoutDashboard, Mail, Plus, Users } from "lucide-react";
import { AdminWorkspaceAccessCard } from "@/components/portal/AdminWorkspaceAccessCard";
import { AdminSubscriptionRecoveryForm } from "@/components/portal/AdminSubscriptionRecoveryForm";
import { AdminWorkspaceDeleteCard } from "@/components/portal/AdminWorkspaceDeleteCard";
import { AdminWorkspaceInvoiceForm } from "@/components/portal/AdminWorkspaceInvoiceForm";
import { AdminWorkspacePicker } from "@/components/portal/AdminWorkspacePicker";
import { AdminWorkspaceProvisioningForm } from "@/components/portal/AdminWorkspaceProvisioningForm";
import { AdminWorkspaceUpgradeCard } from "@/components/portal/AdminWorkspaceUpgradeCard";
import { RoleGuard } from "@/components/portal/RoleGuard";
import { TeamInviteForm } from "@/components/portal/TeamInviteForm";
import { SectionHeader } from "@/components/portal/SectionHeader";
import { listPortalInvoicesByCompany } from "@/lib/portal/billing";
import {
  getPortalAssignedUsersByCompany,
  getPortalCompanies,
  getPortalDashboardCatalog,
  getPortalDashboardConfigsByCompany,
  getLatestPortalPasswordSetupTokenByUserId,
  getPortalSubscriptionByCompany,
  getPortalTeamMembersByCompany,
  getPortalUsageLogsForAdmin,
  getPortalUsageAllowanceByCompany,
} from "@/lib/portal/data";
import { buildPortalMetadata } from "@/lib/portal/metadata";
import { formatDate } from "@/lib/utils";

type AdminWorkspaceView = "overview" | "create" | "users" | "access" | "billing" | "invoices" | "recovery";

export const metadata = buildPortalMetadata(
  "Workspace Provisioning",
  "Internal workspace provisioning, billing setup, and invoicing for the EcoFocus portal.",
);

function formatUsdFromCents(amount: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount / 100);
}

function normalizeView(value?: string): AdminWorkspaceView {
  if (value === "create" || value === "users" || value === "access" || value === "billing" || value === "invoices" || value === "recovery") {
    return value;
  }
  return "overview";
}

function buildWorkspaceHref(view: AdminWorkspaceView, companyId?: string) {
  const params = new URLSearchParams();
  params.set("view", view);
  if (companyId) params.set("company", companyId);
  return `/portal/admin/workspaces?${params.toString()}`;
}

function formatStatusLabel(value?: string | null) {
  return value ? value.replace(/_/g, " ") : "not set";
}

export default async function AdminWorkspacesPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = (await searchParams) || {};
  const selectedCompanyParam = Array.isArray(params.company) ? params.company[0] : params.company;
  const selectedViewParam = Array.isArray(params.view) ? params.view[0] : params.view;
  const selectedView = normalizeView(selectedViewParam);

  return (
    <RoleGuard role="support_admin" redirectTarget="/portal/admin/workspaces">
      {async (access) => {
        const allCompanies = await getPortalCompanies();
        const clientCompanies = allCompanies.filter((company) => company.id !== access.homeCompany.id && company.subscriberType !== "internal");
        const selectedCompany = clientCompanies.find((company) => company.id === selectedCompanyParam) || clientCompanies[0];
        const selectedCompanyId = selectedCompany?.id || "";
        const showHandoff = selectedView === "access";
        const [
          dashboardCatalog,
          selectedSubscription,
          selectedAllowance,
          selectedDashboardConfigs,
          selectedInvoices,
          selectedTeamMembers,
          accessEmailLogs,
          assignedUsers,
        ] = await Promise.all([
          selectedView === "create" ? getPortalDashboardCatalog() : [],
          selectedCompany && selectedView !== "create" ? getPortalSubscriptionByCompany(selectedCompanyId) : null,
          selectedCompany && (selectedView === "access" || selectedView === "billing")
            ? getPortalUsageAllowanceByCompany(selectedCompanyId) : null,
          selectedCompany && selectedView === "overview" ? getPortalDashboardConfigsByCompany(selectedCompanyId) : [],
          selectedCompany && selectedView !== "create" && selectedView !== "users"
            ? listPortalInvoicesByCompany(selectedCompanyId, 8) : [],
          selectedCompany && showHandoff ? getPortalTeamMembersByCompany(selectedCompanyId) : [],
          selectedCompany && showHandoff ? getPortalUsageLogsForAdmin({
            companyId: selectedCompanyId,
            dashboardId: `workspace-access-email:${selectedCompanyId}`,
            limit: 10,
          }) : [],
          selectedCompany && selectedView === "users"
            ? getPortalAssignedUsersByCompany(selectedCompanyId).catch(() => null) : [],
        ]);
        const selectedActiveDashboardConfigs = selectedDashboardConfigs.filter(
          (config) => config.isActive && config.displayrEmbedUrl,
        );
        const selectedClientAdmin = selectedCompany
          ? selectedTeamMembers.find((member) =>
              selectedCompany.subscriberType === "agency"
                ? member.role === "agency_admin" && member.status !== "inactive"
                : member.role === "client_admin" && member.status !== "inactive",
            ) || null
          : null;
        const selectedAccessEmailLog = accessEmailLogs.find((log) => log.metadata?.action === "portal_access_email_sent");
        const fallbackSetupToken =
          !selectedAccessEmailLog && selectedClientAdmin
            ? await getLatestPortalPasswordSetupTokenByUserId(selectedClientAdmin.id)
            : null;
        const selectedAccessEmailSentAt =
          typeof selectedAccessEmailLog?.metadata?.sentAt === "string"
            ? selectedAccessEmailLog.metadata.sentAt
            : selectedAccessEmailLog?.eventAt || fallbackSetupToken?.createdAt || null;
        const selectedAccessEmailSentTo =
          typeof selectedAccessEmailLog?.metadata?.recipientEmail === "string"
            ? selectedAccessEmailLog.metadata.recipientEmail
            : fallbackSetupToken?.email || null;
        const selectedAccessEmailDeliveryStatus =
          selectedAccessEmailLog && selectedAccessEmailLog.metadata?.emailSent === false
            ? "manual_only"
            : selectedAccessEmailLog || fallbackSetupToken
              ? "sent"
              : null;
        const selectedPlanName = selectedSubscription?.planName || "";
        const isSelectedDemoSuite = selectedPlanName === "Demo Suite";
        const hasPaidInvoice = selectedInvoices.some((invoice) => invoice.status === "paid");
        const effectiveBillingStatus =
          selectedSubscription?.billingStatus === "paid" || hasPaidInvoice
            ? "paid"
            : selectedSubscription?.billingStatus || "not_invoiced";
        const renewalLabel = selectedSubscription?.renewalDate
          ? `Renews ${formatDate(selectedSubscription.renewalDate)}`
          : isSelectedDemoSuite
            ? "No renewal date (Demo Suite)"
            : "No renewal date set";
        const planSummaryLabel = selectedSubscription
          ? selectedSubscription.renewalDate
            ? `${selectedSubscription.seatsPurchased} seats · renews ${formatDate(selectedSubscription.renewalDate)}`
            : `${selectedSubscription.seatsPurchased} seats · ${
                isSelectedDemoSuite ? "no renewal date (Demo Suite)" : "no renewal date"
              }`
          : "No subscription record is available yet.";
        const dashboardHref = `/portal/admin/dashboards?company=${encodeURIComponent(selectedCompanyId)}`;
        const workspaceTabs = [
          { href: buildWorkspaceHref("overview", selectedCompanyId), label: "Overview", active: selectedView === "overview" },
          { href: buildWorkspaceHref("users", selectedCompanyId), label: "People", active: selectedView === "users" },
          { href: dashboardHref, label: "Dashboards", active: false },
          { href: buildWorkspaceHref("access", selectedCompanyId), label: "Access emails", active: selectedView === "access" },
          { href: buildWorkspaceHref("billing", selectedCompanyId), label: "Billing", active: selectedView === "billing" },
          { href: buildWorkspaceHref("invoices", selectedCompanyId), label: "Invoices", active: selectedView === "invoices" },
          { href: buildWorkspaceHref("recovery", selectedCompanyId), label: "Recovery", active: selectedView === "recovery" },
        ];

        return (
          <div className="space-y-5">
            <section className="rounded-2xl border border-emerald-950/10 bg-white">
              <div className="flex flex-wrap items-start justify-between gap-4 px-5 py-5 sm:px-7">
                <div>
                  <h1 className="text-3xl font-semibold tracking-tight text-emerald-950">Manage workspaces</h1>
                  <p className="mt-2 text-sm text-slate-600">Manage client accounts, dashboard access, and subscriptions.</p>
                </div>
                {selectedView !== "create" ? (
                  <Link
                    href={buildWorkspaceHref("create", selectedCompanyId)}
                    className="inline-flex items-center gap-2 rounded-xl bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-950"
                  >
                    <Plus aria-hidden="true" className="h-4 w-4" /> New workspace
                  </Link>
                ) : (
                  <Link href={buildWorkspaceHref("overview", selectedCompanyId)} className="text-sm font-semibold text-emerald-800 underline">
                    Back to workspaces
                  </Link>
                )}
              </div>
              {selectedView !== "create" ? (
                <div className="border-t border-emerald-950/10 px-5 pt-4 sm:px-7">
                  <AdminWorkspacePicker
                    compact
                    companies={clientCompanies.map((company) => ({
                      id: company.id,
                      name: company.name,
                      subtitle: company.subscriberType === "agency" ? "Agency workspace" : "Client workspace",
                    }))}
                    selectedCompanyId={selectedCompanyId}
                  />
                  {selectedCompany ? (
                    <nav aria-label="Company workspace" className="mt-4 flex flex-wrap gap-x-4 gap-y-1">
                      {workspaceTabs.map((tab) => (
                        <Link
                          key={tab.href}
                          href={tab.href}
                          aria-current={tab.active ? "page" : undefined}
                          className={`border-b-2 px-1 py-3 text-sm font-semibold ${tab.active
                            ? "border-emerald-700 text-emerald-950"
                            : "border-transparent text-slate-600 hover:border-emerald-300 hover:text-emerald-950"}`}
                        >
                          {tab.label}
                        </Link>
                      ))}
                    </nav>
                  ) : <p className="pb-4 pt-3 text-sm text-slate-600">Create a workspace to get started.</p>}
                </div>
              ) : null}
            </section>

            {selectedView === "overview" && selectedCompany ? (
              <section className="space-y-5">
                <div className="rounded-2xl border border-emerald-950/10 bg-white p-5 sm:p-7">
                  <h2 className="text-2xl font-semibold tracking-tight text-emerald-950">{selectedCompany.name}</h2>
                  <p className="mt-1 text-sm text-slate-600">{selectedPlanName || "No subscription"}</p>
                  <dl className="mt-5 grid gap-4 border-t border-slate-200 pt-5 sm:grid-cols-3">
                    <div>
                      <dt className="text-sm text-slate-600">Seats used</dt>
                      <dd className="mt-1 text-lg font-semibold text-emerald-950">
                        {selectedSubscription ? `${selectedSubscription.seatsUsed} of ${selectedSubscription.seatsPurchased}` : "No plan"}
                      </dd>
                      <dd className="mt-1 text-sm text-slate-600">{selectedSubscription ? renewalLabel : null}</dd>
                    </div>
                    <div>
                      <dt className="text-sm text-slate-600">Dashboards assigned</dt>
                      <dd className="mt-1 text-lg font-semibold text-emerald-950">{selectedActiveDashboardConfigs.length}</dd>
                    </div>
                    <div>
                      <dt className="text-sm text-slate-600">Billing status</dt>
                      <dd className="mt-1 text-lg font-semibold capitalize text-emerald-950">{formatStatusLabel(effectiveBillingStatus)}</dd>
                    </div>
                  </dl>
                </div>

                <div className="grid gap-3 md:grid-cols-3">
                  {[
                    { href: buildWorkspaceHref("users", selectedCompanyId), title: "Assign a user", description: "Invite someone new or add an existing portal user.", icon: Users },
                    { href: dashboardHref, title: "Assign dashboards", description: "Choose which research dashboards this company can open.", icon: LayoutDashboard },
                    { href: buildWorkspaceHref("access", selectedCompanyId), title: "Manage access emails", description: "Review or send the company admin’s setup email.", icon: Mail },
                  ].map(({ href, title, description, icon: Icon }) => (
                    <Link key={href} href={href} className="group rounded-2xl border border-emerald-950/10 bg-white p-5 hover:border-emerald-600 hover:bg-emerald-50">
                      <div className="flex items-center justify-between gap-3 text-emerald-800">
                        <Icon aria-hidden="true" className="h-5 w-5" />
                        <ArrowUpRight aria-hidden="true" className="h-4 w-4" />
                      </div>
                      <h3 className="mt-3 font-semibold text-emerald-950">{title}</h3>
                      <p className="mt-1 text-sm text-slate-600">{description}</p>
                    </Link>
                  ))}
                </div>
              </section>
            ) : null}

            {selectedView === "users" ? (
              <section className="grid items-start gap-5 xl:grid-cols-2">
                <div className="rounded-2xl border border-emerald-950/10 bg-white p-5 sm:p-7">
                  {selectedCompany && selectedSubscription ? (
                    <>
                      <h2 className="text-xl font-semibold tracking-tight text-emerald-950">Assign a user</h2>
                      <p className="mt-2 text-sm text-slate-600">
                        New users receive a password setup email. Existing members can use their current login.
                      </p>
                      <TeamInviteForm
                        key={selectedCompany.id}
                        companyId={selectedCompany.id}
                        canManage={!access.isPreviewMode}
                        seatsAvailable={selectedSubscription.seatsPurchased - selectedSubscription.seatsUsed}
                        subscriberType={selectedCompany.subscriberType || "brand"}
                      />
                    </>
                  ) : (
                    <p className="text-sm text-slate-600">Select a client workspace with a subscription to assign users.</p>
                  )}
                </div>
                {selectedCompany ? (
                  <div className="rounded-2xl border border-emerald-950/10 bg-white p-5 sm:p-7">
                    <h2 className="text-xl font-semibold tracking-tight text-emerald-950">People at {selectedCompany.name}</h2>
                    {assignedUsers?.length ? (
                      <ul className="mt-3 divide-y divide-slate-200">
                        {assignedUsers.map((user) => (
                          <li key={user.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 text-sm">
                            <div className="min-w-0 break-words">
                              <p className="font-medium text-slate-950">{user.name}</p>
                              <p className="text-slate-600">{user.email}</p>
                            </div>
                            <span className={`rounded-full px-2.5 py-1 text-xs font-medium capitalize ${user.status === "active" ? "bg-emerald-100 text-emerald-950" : "bg-slate-100 text-slate-700"}`}>
                              {user.status}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-2 text-sm text-slate-600">
                        {assignedUsers ? "No users assigned yet." : "Unable to load assigned users."}
                      </p>
                    )}
                  </div>
                ) : null}
              </section>
            ) : null}

            {selectedView === "access" ? (
              <section>
                {selectedCompany && selectedSubscription ? (
                  <div className="grid items-start gap-5 xl:grid-cols-2">
                    <AdminWorkspaceUpgradeCard
                      annualHoursLimit={selectedAllowance?.annualHoursLimit || null}
                      companyId={selectedCompany.id}
                      companyName={selectedCompany.name}
                      planName={selectedSubscription.planName}
                      seatsPurchased={selectedSubscription.seatsPurchased}
                      stripeCustomerId={selectedCompany.stripeCustomerId}
                    />
                    <AdminWorkspaceAccessCard
                      accessEmailDeliveryStatus={selectedAccessEmailDeliveryStatus}
                      accessEmailSentAt={selectedAccessEmailSentAt}
                      accessEmailSentTo={selectedAccessEmailSentTo}
                      adminEmail={selectedClientAdmin?.email || null}
                      adminName={selectedClientAdmin?.name || null}
                      billingStatus={effectiveBillingStatus}
                      companyId={selectedCompany.id}
                      companyName={selectedCompany.name}
                      planName={selectedSubscription.planName}
                    />
                  </div>
                ) : (
                  <div className="rounded-[32px] border border-slate-200 bg-white p-6">
                    <SectionHeader
                      eyebrow="Access"
                      title="Access handoff"
                      description="Select a workspace with a subscription record before sending setup email."
                    />
                  </div>
                )}
              </section>
            ) : null}

            {selectedView === "create" ? (
              <section className="rounded-[32px] border border-slate-200 bg-white p-6">
                <SectionHeader
                  eyebrow="New Workspace"
                  title="Create a company workspace"
                  description="Set up the workspace record, initial client admin, usage allowance, billing contact, and dashboard assignment in one focused workflow."
                />
                <div className="mt-6">
                  <AdminWorkspaceProvisioningForm
                    dashboards={dashboardCatalog
                      .filter((dashboard) => dashboard.availableToAll)
                      .map((dashboard) => ({
                      id: dashboard.id,
                      name: dashboard.name,
                      accessTag: dashboard.accessTag,
                    }))}
                  />
                </div>
              </section>
            ) : null}

            {selectedView === "billing" ? (
              <section>
                <div className="rounded-[32px] border border-slate-200 bg-white p-6">
                  <SectionHeader
                    eyebrow="Billing"
                    title={selectedCompany ? `${selectedCompany.name} billing` : "Billing tools"}
                    description={
                      selectedCompany
                        ? "Review the current billing contact and send a Stripe invoice when the workspace is ready to purchase."
                        : "Select a workspace to manage billing."
                    }
                  />

                  {selectedCompany ? (
                    <div className="mt-6 space-y-6">
                      <div className="grid gap-4 md:grid-cols-2">
                        <div className="rounded-[24px] bg-slate-50 p-4 text-sm text-slate-600">
                          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Billing contact</p>
                          <p className="mt-2 font-semibold text-slate-950">{selectedCompany.billingContactName || "Not set"}</p>
                          <p className="mt-1">{selectedCompany.billingEmail || "No billing email saved yet."}</p>
                        </div>
                        <div className="rounded-[24px] bg-slate-50 p-4 text-sm text-slate-600">
                          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Plan summary</p>
                          <p className="mt-2 font-semibold text-slate-950">{selectedSubscription?.planName || "No plan record"}</p>
                          <p className="mt-1">
                            {planSummaryLabel}
                          </p>
                          <p className="mt-1">
                            {selectedAllowance
                              ? `${selectedAllowance.annualHoursLimit} annual dashboard hours`
                              : "No allowance window has been configured yet."}
                          </p>
                        </div>
                      </div>

                      <AdminWorkspaceInvoiceForm
                        companyId={selectedCompany.id}
                        companyName={selectedCompany.name}
                        billingEmail={selectedCompany.billingEmail}
                      />
                    </div>
                  ) : (
                    <div className="mt-6 rounded-[24px] bg-slate-50 p-4 text-sm text-slate-600">
                      No workspace selected yet.
                    </div>
                  )}
                </div>
              </section>
            ) : null}

            {selectedView === "invoices" ? (
              <section>
                <div className="rounded-[32px] border border-slate-200 bg-white p-6">
                  <SectionHeader
                    eyebrow="Invoices"
                    title="Recent billing activity"
                    description="Stripe invoices are listed here so support can quickly confirm what was sent and what is still outstanding."
                  />
                  <div className="mt-6 space-y-3">
                    {selectedInvoices.length ? (
                      selectedInvoices.map((invoice) => (
                        <div key={invoice.id} className="rounded-[24px] bg-slate-50 p-4">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div>
                              <p className="font-semibold text-slate-950">{invoice.description || invoice.number || invoice.id}</p>
                              <p className="mt-1 text-sm text-slate-600">
                                {formatUsdFromCents(invoice.amountDue)} · {invoice.status}
                              </p>
                            </div>
                            <div className="flex flex-wrap gap-3">
                              {invoice.hostedInvoiceUrl ? (
                                <a
                                  href={invoice.hostedInvoiceUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700"
                                >
                                  Open invoice
                                </a>
                              ) : null}
                              {invoice.invoicePdf ? (
                                <a
                                  href={invoice.invoicePdf}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700"
                                >
                                  PDF
                                </a>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="rounded-[24px] bg-slate-50 p-4 text-sm text-slate-600">
                        No recent invoices are available for the selected workspace yet.
                      </div>
                    )}
                  </div>
                </div>
              </section>
            ) : null}

            {selectedView === "recovery" ? (
              <section>
                <div className="rounded-[32px] border border-amber-200 bg-amber-50 p-6">
                  <SectionHeader
                    eyebrow="Advanced Recovery"
                    title={selectedCompany ? `${selectedCompany.name} recovery controls` : "Recovery controls"}
                    description="Use this only after a failed webhook, billing correction, or manual Stripe cleanup. Normal billing work should happen in the Billing view."
                  />

                  {selectedCompany && selectedSubscription ? (
                    <div className="mt-6 space-y-5">
                      <div className="rounded-[24px] border border-amber-200 bg-white p-5">
                        <AdminSubscriptionRecoveryForm
                          companyId={selectedCompany.id}
                          planName={selectedSubscription.planName}
                          subscriptionStatus={selectedSubscription.status}
                          billingStatus={effectiveBillingStatus}
                          renewalDate={selectedSubscription.renewalDate || ""}
                          stripeCustomerId={selectedCompany.stripeCustomerId}
                          stripeSubscriptionId={selectedSubscription.stripeSubscriptionId}
                          billingContactName={selectedCompany.billingContactName}
                          billingEmail={selectedCompany.billingEmail}
                        />
                      </div>
                      <AdminWorkspaceDeleteCard
                        companyId={selectedCompany.id}
                        companyName={selectedCompany.name}
                      />
                    </div>
                  ) : (
                    <div className="mt-6 rounded-[24px] bg-white p-4 text-sm text-slate-600">
                      Select a workspace with a subscription record before using recovery controls.
                    </div>
                  )}
                </div>
              </section>
            ) : null}
          </div>
        );
      }}
    </RoleGuard>
  );
}
