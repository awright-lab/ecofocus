import Link from "next/link";
import { AdminWorkspacePicker } from "@/components/portal/AdminWorkspacePicker";
import { AdminSubscriptionCapacityForm } from "@/components/portal/AdminSubscriptionCapacityForm";
import { AdminUsageAllowanceForm } from "@/components/portal/AdminUsageAllowanceForm";
import { RoleGuard } from "@/components/portal/RoleGuard";
import { SectionHeader } from "@/components/portal/SectionHeader";
import {
  formatPortalUsageDuration,
  getPortalBilledUsageMinutes,
  getPortalCompanies,
  getPortalSubscriptionByCompany,
  getPortalUsageAllowanceByCompany,
} from "@/lib/portal/data";
import { buildPortalMetadata } from "@/lib/portal/metadata";
import { formatDate } from "@/lib/utils";

export const metadata = buildPortalMetadata(
  "Usage Controls",
  "Internal usage, allowance, and seat capacity controls for the EcoFocus portal.",
);

export default async function AdminUsagePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = (await searchParams) || {};
  const selectedCompanyParam = Array.isArray(params.company) ? params.company[0] : params.company;

  return (
    <RoleGuard role="support_admin" redirectTarget="/portal/admin/usage">
      {async (access) => {
        const companies = (await getPortalCompanies()).filter((company) => company.id !== access.company.id);
        const selectedCompany =
          companies.find((company) => company.id === (selectedCompanyParam || companies[0]?.id)) || null;
        const selectedCompanyId = selectedCompany?.id || "";
        const [licensedAllowance, demoAllowance, subscription] = selectedCompanyId
          ? await Promise.all([
              getPortalUsageAllowanceByCompany(selectedCompanyId),
              getPortalUsageAllowanceByCompany(selectedCompanyId, "demo"),
              getPortalSubscriptionByCompany(selectedCompanyId),
            ])
          : [null, null, null];
        const isDemoSuite = subscription?.planName === "Demo Suite";
        const [licensedUsage, demoUsage] = await Promise.all([
          selectedCompanyId && !isDemoSuite && licensedAllowance
            ? getPortalBilledUsageMinutes(selectedCompanyId, licensedAllowance)
            : null,
          selectedCompanyId && demoAllowance
            ? getPortalBilledUsageMinutes(selectedCompanyId, demoAllowance, "demo")
            : null,
        ]);
        const allowances = [
          {
            pool: "licensed",
            title: "Licensed hours",
            description: "Allowance for the workspace’s licensed dashboards.",
            allowance: licensedAllowance,
            usage: licensedUsage,
          },
          {
            pool: "demo",
            title: "Demo hours",
            description: "Allowance for dashboards tagged Demo. Client admins can allocate these hours on the Team page.",
            allowance: demoAllowance,
            usage: demoUsage,
          },
        ] as const;
        const visibleAllowances = isDemoSuite ? allowances.filter(({ pool }) => pool === "demo") : allowances;
        const seatsPurchased = subscription?.seatsPurchased ?? 0;
        const seatsUsed = subscription?.seatsUsed ?? 0;
        const seatsRemaining = Math.max(seatsPurchased - seatsUsed, 0);
        const seatUsagePercent = seatsPurchased ? Math.min(Math.round((seatsUsed / seatsPurchased) * 100), 999) : 0;
        const seatHealthLabel =
          seatUsagePercent >= 100 ? "Seat limit reached" : seatUsagePercent >= 85 ? "Nearly full" : "Capacity available";

        return (
          <div className="space-y-6">
            <section className="rounded-md border border-slate-200 bg-white p-6">
              <SectionHeader
                eyebrow="Internal Admin"
                title="Usage controls"
                description="Manage client allowance windows, tracked hour totals, and seat capacity from one dedicated controls page."
                actions={
                  <Link
                    href={`/portal/admin/audit${selectedCompanyId ? `?company=${encodeURIComponent(selectedCompanyId)}` : ""}`}
                    className="rounded border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700"
                  >
                    Open audit
                  </Link>
                }
              />
            </section>

            <AdminWorkspacePicker
              companies={companies.map((company) => ({
                id: company.id,
                name: company.name,
                subtitle: company.subscriberType === "agency" ? "Agency workspace" : "Client workspace",
              }))}
              selectedCompanyId={selectedCompanyId}
            />

            <section className="grid gap-4 md:grid-cols-4">
              <div className="rounded-md border border-slate-200 bg-white p-5">
                <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-slate-500">Selected workspace</p>
                <p className="mt-2 text-lg font-semibold text-slate-950">{selectedCompany?.name || "No workspace selected"}</p>
              </div>
              {visibleAllowances.map(({ pool, title, allowance }) => (
                <div key={pool} className="rounded-md border border-emerald-200 bg-emerald-50 p-5">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-emerald-700">{title}</p>
                  <p className="mt-2 text-3xl font-semibold text-emerald-950">{allowance?.annualHoursLimit ?? "—"}</p>
                  <p className="mt-2 text-sm text-emerald-900/80">{allowance ? "Configured allowance" : "No allowance set"}</p>
                </div>
              ))}
              <div className="rounded-md border border-amber-200 bg-amber-50 p-5">
                <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-amber-700">Seat availability</p>
                <p className="mt-2 text-3xl font-semibold text-amber-950">{seatsRemaining}</p>
                <p className="mt-2 text-sm text-amber-900/80">Open seats remaining</p>
              </div>
            </section>

            {selectedCompany ? (
              <section className="grid gap-6 xl:grid-cols-2">
                {visibleAllowances.map(({ pool, title, description, allowance, usage }) => {
                  const cap = allowance?.annualHoursLimit ?? 0;
                  const usedMinutes = allowance && usage
                    ? allowance.hoursUsed * 60 + usage.totalMinutes
                    : null;
                  const remainingMinutes = usedMinutes === null ? null : Math.max(cap * 60 - usedMinutes, 0);
                  const utilization = usedMinutes === null || cap === 0
                    ? null
                    : Math.min(100, Math.round((usedMinutes / (cap * 60)) * 100));
                  return (
                    <div key={pool} className="rounded-md border border-slate-200 bg-white p-6">
                      <h3 className="text-lg font-semibold text-slate-950">{title} allowance</h3>
                      <p className="mt-2 text-sm leading-6 text-slate-600">{description}</p>
                      {allowance ? (
                        <div className="mt-5 rounded-md bg-slate-50 p-4">
                          <dl className="grid grid-cols-2 gap-4 text-sm">
                            <div>
                              <dt className="text-slate-600">Hours used</dt>
                              <dd className="mt-1 font-semibold text-slate-950">
                                {usedMinutes === null ? "Unavailable" : formatPortalUsageDuration(usedMinutes)}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-slate-600">Hours remaining</dt>
                              <dd className="mt-1 font-semibold text-slate-950">
                                {remainingMinutes === null ? "Unavailable" : formatPortalUsageDuration(remainingMinutes)}
                              </dd>
                            </div>
                          </dl>
                          {utilization !== null ? (
                            <progress
                              aria-label={`${title} used`}
                              value={utilization}
                              max={100}
                              className={`mt-3 h-2 w-full rounded-full ${utilization >= 100
                                ? "accent-rose-600"
                                : utilization >= 85 ? "accent-amber-600" : "accent-emerald-600"}`}
                            />
                          ) : null}
                        </div>
                      ) : null}
                      {allowance?.periodStart && allowance.periodEnd ? (
                        <p className="mt-4 text-sm text-slate-600">
                          Current period {formatDate(allowance.periodStart)} to {formatDate(allowance.periodEnd)}
                        </p>
                      ) : null}
                      <div className="mt-5">
                        <AdminUsageAllowanceForm
                          key={`${selectedCompany.id}:${pool}`}
                          companyId={selectedCompany.id}
                          usagePool={pool}
                          annualHoursLimit={cap}
                          hoursUsed={allowance?.hoursUsed ?? 0}
                          periodStart={allowance?.periodStart}
                          periodEnd={allowance?.periodEnd}
                        />
                      </div>
                    </div>
                  );
                })}
              </section>
            ) : null}

            <section className="grid gap-6 xl:grid-cols-2">
              <div className="rounded-md border border-slate-200 bg-white p-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h3 className="text-lg font-semibold text-slate-950">Seat utilization</h3>
                    <p className="mt-2 text-sm leading-6 text-slate-600">
                      See whether seat capacity is comfortably available or close to needing a subscription change.
                    </p>
                  </div>
                  <p className="rounded bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700">
                    {seatHealthLabel}
                  </p>
                </div>
                <div className="mt-5 rounded-md bg-slate-50 p-5">
                  <div className="flex items-end justify-between gap-4">
                    <div>
                      <p className="text-3xl font-semibold text-slate-950">{seatUsagePercent}%</p>
                      <p className="mt-2 text-sm text-slate-600">
                        {seatsUsed} of {seatsPurchased} seats in use
                      </p>
                    </div>
                    <div className="text-right text-sm text-slate-600">
                      <p>{seatsRemaining} seats remaining</p>
                    </div>
                  </div>
                  <div className="mt-4 h-3 overflow-hidden rounded-full bg-white">
                    <div
                      className={`h-full rounded-full ${
                        seatUsagePercent >= 100
                          ? "bg-rose-500"
                          : seatUsagePercent >= 85
                            ? "bg-amber-500"
                            : "bg-sky-500"
                      }`}
                      style={{ width: `${Math.min(seatUsagePercent, 100)}%` }}
                    />
                  </div>
                </div>
              </div>
              <div className="rounded-md border border-slate-200 bg-white p-6">
                <h3 className="text-lg font-semibold text-slate-950">Seat capacity</h3>
                <p className="mt-3 text-sm leading-6 text-slate-600">
                  Update purchased seats and current seat usage when subscriptions expand or account cleanup changes the licensed team count.
                </p>

                {selectedCompany && subscription ? (
                  <div className="mt-6 rounded-md bg-slate-50 p-5">
                    <div className="grid gap-4 md:grid-cols-3">
                      <div className="rounded-md bg-white p-4">
                        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Plan</p>
                        <p className="mt-2 text-sm font-semibold text-slate-900">{subscription.planName}</p>
                      </div>
                      <div className="rounded-md bg-white p-4">
                        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Status</p>
                        <p className="mt-2 text-sm font-semibold text-slate-900">{subscription.status}</p>
                      </div>
                      <div className="rounded-md bg-white p-4">
                        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Renewal</p>
                        <p className="mt-2 text-sm font-semibold text-slate-900">
                          {subscription.renewalDate
                            ? formatDate(subscription.renewalDate)
                            : isDemoSuite
                              ? "No renewal date (Demo Suite)"
                              : "No renewal date set"}
                        </p>
                      </div>
                    </div>

                    <div className="mt-4">
                      <AdminSubscriptionCapacityForm
                        companyId={selectedCompany.id}
                        seatsPurchased={subscription.seatsPurchased}
                        seatsUsed={subscription.seatsUsed}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="mt-6 rounded-md bg-slate-50 p-5 text-sm text-slate-600">
                    Select a client company with a seeded subscription before adjusting seat capacity.
                  </div>
                )}
              </div>
            </section>

            <section className="grid gap-6 xl:grid-cols-3">
              <div className="rounded-md border border-slate-200 bg-white p-6">
                <h3 className="text-lg font-semibold text-slate-950">When to use this page</h3>
                <p className="mt-3 text-sm leading-6 text-slate-600">
                  Use this page for contract-driven changes, allowance corrections, and license updates. Use Audit when you need to investigate who used what and when.
                </p>
              </div>
              <div className="rounded-md border border-slate-200 bg-white p-6">
                <h3 className="text-lg font-semibold text-slate-950">Allowance review workflow</h3>
                <p className="mt-3 text-sm leading-6 text-slate-600">
                  Check tracked session history on Audit first, then return here to correct the allowance period or granted hours if the account record needs an update.
                </p>
              </div>
              <div className="rounded-md border border-slate-200 bg-white p-6">
                <h3 className="text-lg font-semibold text-slate-950">Seat cleanup workflow</h3>
                <p className="mt-3 text-sm leading-6 text-slate-600">
                  Adjust seat usage here after invite cleanup, subscription expansion, or account migrations so subscriber capacity stays aligned with the actual portal team.
                </p>
              </div>
            </section>
          </div>
        );
      }}
    </RoleGuard>
  );
}
