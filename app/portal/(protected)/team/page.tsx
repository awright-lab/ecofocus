import Link from "next/link";
import { Fragment } from "react";
import { TeamInviteHistory } from "@/components/portal/TeamInviteHistory";
import { TeamInviteForm } from "@/components/portal/TeamInviteForm";
import { TeamInvitationTabs } from "@/components/portal/TeamInvitationTabs";
import { TeamMemberActions } from "@/components/portal/TeamMemberActions";
import { TeamMemberHourActivity, teamHourActivityHref } from "@/components/portal/TeamMemberHourActivity";
import { TeamMemberUsageAllocation } from "@/components/portal/TeamMemberUsageAllocation";
import { SectionHeader } from "@/components/portal/SectionHeader";
import { requirePortalRole } from "@/lib/portal/auth";
import {
  formatPortalUsageDuration,
  getPortalBilledUsageMinutes,
  getPortalTeamInvitesByCompany,
  getPortalTeamMembers,
  getPortalUsageAllowanceByCompany,
  getPortalUsageAllocationsByCompany,
  getPortalUsersByIds,
  isPortalWorkspaceManager,
} from "@/lib/portal/data";
import { buildPortalMetadata } from "@/lib/portal/metadata";
import { canViewTeamHourActivity, getTeamMemberHourActivity } from "@/lib/portal/team-hour-activity";
import { formatDate, formatDateTime } from "@/lib/utils";

export const metadata = buildPortalMetadata(
  "Team",
  "Private team, seat, and dashboard usage view for the EcoFocus portal.",
);

export default async function TeamPage({
  searchParams,
}: {
  searchParams?: Promise<{ hoursFor?: string | string[]; hoursBefore?: string | string[] }>;
}) {
  const access = await requirePortalRole("client_admin", "/portal/team");
  const canManageTeam = isPortalWorkspaceManager(access.effectiveRole);
  const [params, teamMembers, usageAllowance, usageAllocations, inviteHistory, canViewActivity] = await Promise.all([
    searchParams,
    getPortalTeamMembers(access.effectiveUser, access.company.id),
    getPortalUsageAllowanceByCompany(access.company.id),
    getPortalUsageAllocationsByCompany(access.company.id),
    canManageTeam ? getPortalTeamInvitesByCompany(access.company.id) : Promise.resolve([]),
    canManageTeam ? canViewTeamHourActivity(access.user, access.company.id) : Promise.resolve(false),
  ]);
  const activityMember = canViewActivity ? teamMembers.find((member) => member.id === params?.hoursFor) : undefined;
  const activityCursor = typeof params?.hoursBefore === "string" ? params.hoursBefore : undefined;
  const usageAllocationsByUserId = new Map(usageAllocations.map((allocation) => [allocation.userId, allocation]));
  const inviteActorIds = Array.from(new Set(inviteHistory.map((invite) => invite.invitedByUserId)));
  const [inviteActors, hourActivity, billedUsage] = await Promise.all([
    getPortalUsersByIds(inviteActorIds),
    activityMember ? getTeamMemberHourActivity(access.company.id, activityMember.id, activityCursor) : null,
    canViewActivity ? getPortalBilledUsageMinutes(access.company.id, usageAllowance) : null,
  ]);
  const inviteActorsById = new Map(inviteActors.map((user) => [user.id, user]));
  const seatsAvailable = access.subscription.seatsPurchased - access.subscription.seatsUsed;
  const invitedCount = teamMembers.filter((member) => member.status === "invited").length;
  const activeCount = teamMembers.filter((member) => member.status === "active").length;
  const allocatedHoursTotal = usageAllocations.reduce((total, allocation) => total + allocation.allocatedHours, 0);
  const annualHoursLimit = usageAllowance?.annualHoursLimit ?? 0;
  const unallocatedHours = Math.max(annualHoursLimit - allocatedHoursTotal, 0);
  const companyUsedMinutes = billedUsage
    ? (usageAllowance?.hoursUsed ?? 0) * 60 + billedUsage.totalMinutes
    : null;
  const companyRemaining = annualHoursLimit > 0
    ? companyUsedMinutes === null
      ? "Unavailable"
      : formatPortalUsageDuration(Math.max(annualHoursLimit * 60 - companyUsedMinutes, 0))
    : "No hour limit set";
  const allocatedMembers = usageAllocations
    .map((allocation) => ({
      allocation,
      member: teamMembers.find((member) => member.id === allocation.userId) || null,
    }))
    .filter((item) => item.allocation.allocatedHours > 0);

  function memberBalance(memberId: string) {
    const allocatedHours = usageAllocationsByUserId.get(memberId)?.allocatedHours;
    const allocatedMinutes = allocatedHours ? allocatedHours * 60 : null;
    const usedMinutes = billedUsage
      ? Object.hasOwn(billedUsage.minutesByUser, memberId) ? billedUsage.minutesByUser[memberId] : 0
      : null;
    return {
      allocatedMinutes,
      usedMinutes,
      remainingMinutes: allocatedMinutes === null || usedMinutes === null
        ? null
        : Math.max(allocatedMinutes - usedMinutes, 0),
    };
  }

  return (
    <div className="space-y-6">
      <section className="rounded-md border border-slate-200 bg-white p-6">
        <SectionHeader
          eyebrow="Team"
          title="Team access"
          description={
            access.isPreviewMode
              ? "This read-only preview shows the team management workspace as the simulated admin role would see it."
              : "Review seat availability, see active teammates, and manage access for your workspace."
          }
        />
      </section>

      <section className="rounded-md border border-slate-200 bg-white p-6">
        <h3 className="text-lg font-semibold text-slate-950">Seat summary</h3>
        <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-md bg-slate-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Purchased</p>
            <p className="mt-2 text-3xl font-semibold text-slate-900">{access.subscription.seatsPurchased}</p>
          </div>
          <div className="rounded-md bg-slate-950 p-4 text-white">
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-400">Available</p>
            <p className="mt-2 text-3xl font-semibold">{seatsAvailable}</p>
          </div>
          <div className="rounded-md bg-slate-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Active</p>
            <p className="mt-2 text-3xl font-semibold text-slate-900">{activeCount}</p>
          </div>
          <div className="rounded-md bg-slate-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Invited</p>
            <p className="mt-2 text-3xl font-semibold text-slate-900">{invitedCount}</p>
          </div>
        </div>
      </section>

      <section className="rounded-md border border-slate-200 bg-white p-6">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <h3 className="text-lg font-semibold text-slate-950">Dashboard hours</h3>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              {usageAllowance?.periodStart && usageAllowance.periodEnd
                ? `Allowance period ${formatDate(usageAllowance.periodStart)} – ${formatDate(usageAllowance.periodEnd)}`
                : "Dashboard usage and teammate allocations for this company."}
            </p>
          </div>
          <dl className="flex items-baseline gap-2 self-start rounded bg-slate-50 px-4 py-2 text-sm ring-1 ring-slate-200">
            <dt className="text-slate-600">Plan hours</dt>
            <dd className="font-semibold tabular-nums text-slate-900">{annualHoursLimit || "Included"}</dd>
          </dl>
        </div>
        <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-md bg-slate-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Hours left to assign</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums text-slate-900">{annualHoursLimit ? unallocatedHours : "No hour limit set"}</p>
          </div>
          <div className="rounded-md bg-sky-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-sky-700">Allocated</p>
            <p className="mt-2 text-3xl font-semibold text-sky-950">{allocatedHoursTotal}</p>
          </div>
          {canViewActivity ? (
            <>
              <div className="rounded-md bg-slate-50 p-4">
                <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Company hours used</p>
                <p className="mt-2 text-3xl font-semibold text-slate-900">
                  {companyUsedMinutes === null ? "Unavailable" : formatPortalUsageDuration(companyUsedMinutes)}
                </p>
              </div>
              <div className="rounded-md bg-emerald-50 p-4">
                <p className="text-xs font-semibold uppercase tracking-[0.22em] text-emerald-700">Company hours remaining</p>
                <p className="mt-2 text-3xl font-semibold text-emerald-950">{companyRemaining}</p>
              </div>
            </>
          ) : null}
        </div>
        <div className="mt-5 rounded-md border border-slate-200 bg-slate-50 p-4">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Assigned by teammate</p>
          {allocatedMembers.length ? (
            <div className="mt-3 divide-y divide-slate-200">
              {allocatedMembers.map(({ allocation, member }) => {
                const balance = memberBalance(allocation.userId);

                return (
                  <div key={allocation.userId} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <div>
                      <p className="text-sm font-semibold text-slate-900">{member?.name || allocation.userId}</p>
                      <p className="text-xs text-slate-500">{member?.email || "Workspace teammate"}</p>
                    </div>
                    <dl className="grid min-w-[240px] grid-cols-3 gap-3 text-sm tabular-nums">
                      <div>
                        <dt className="text-xs text-slate-500">Allocated</dt>
                        <dd className="font-semibold text-slate-900">{formatPortalUsageDuration(allocation.allocatedHours * 60)}</dd>
                      </div>
                      {canViewActivity ? (
                        <>
                          <div>
                            <dt className="text-xs text-slate-500">Used</dt>
                            <dd className="font-semibold text-slate-900">
                              {balance.usedMinutes === null ? "Unavailable" : formatPortalUsageDuration(balance.usedMinutes)}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-xs text-slate-500">Remaining</dt>
                            <dd className="font-semibold text-emerald-900">
                              {balance.remainingMinutes === null ? "Unavailable" : formatPortalUsageDuration(balance.remainingMinutes)}
                            </dd>
                          </div>
                        </>
                      ) : null}
                    </dl>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="mt-3 text-sm text-slate-600">No teammate hours have been assigned yet.</p>
          )}
        </div>
      </section>

      <section className="rounded-md border border-slate-200 bg-white p-6">
        <h3 id="team-members" className="text-lg font-semibold text-slate-950">Team members</h3>
        <div className="mt-5 overflow-x-auto rounded-md border border-slate-200 bg-white">
          <div className="hidden grid-cols-[minmax(220px,1.3fr)_minmax(120px,0.75fr)_minmax(110px,0.65fr)_minmax(130px,0.7fr)_minmax(190px,0.95fr)_minmax(130px,0.7fr)] border-b border-slate-200 bg-slate-50/80 px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500 lg:grid">
            <span>Teammate</span>
            <span>Role</span>
            <span>Status</span>
            <span>Seat</span>
            <span>Hours</span>
            <span className="text-right">Actions</span>
          </div>
          {teamMembers.map((member) => {
            const balance = memberBalance(member.id);

            return (
              <Fragment key={member.id}>
                <div className="grid gap-4 border-b border-slate-100 bg-white px-5 py-4 last:border-b-0 lg:grid-cols-[minmax(220px,1.3fr)_minmax(120px,0.75fr)_minmax(110px,0.65fr)_minmax(130px,0.7fr)_minmax(190px,0.95fr)_minmax(130px,0.7fr)] lg:items-center">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900">{member.name}</p>
                    <p className="truncate text-sm text-slate-600">{member.email}</p>
                  </div>
                  <div className="border-slate-200 lg:border-l lg:pl-4">
                    <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400 lg:hidden">
                      Role
                    </p>
                    <p className="text-sm capitalize text-slate-700">{member.role.replace("_", " ")}</p>
                  </div>
                  <div>
                    <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400 lg:hidden">
                      Status
                    </p>
                    <span className="inline-flex rounded-sm bg-slate-50 px-2 py-0.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-200">
                      {member.status}
                    </span>
                  </div>
                  <div className="border-slate-200 lg:border-l lg:pl-4">
                    <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400 lg:hidden">
                      Seat
                    </p>
                    <p className="text-sm text-slate-500">
                      {member.status === "invited" ? "Reserved" : member.status === "active" ? "Assigned" : "Inactive"}
                    </p>
                  </div>
                  <div>
                    <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400 lg:hidden">
                      Hours
                    </p>
                    {member.role === "client_user" || member.role === "agency_user" ? (
                      <TeamMemberUsageAllocation
                        userId={member.id}
                        allocatedHours={usageAllocationsByUserId.get(member.id)?.allocatedHours ?? null}
                        canManage={canManageTeam}
                        readOnly={access.isPreviewMode}
                      />
                    ) : canViewActivity && isPortalWorkspaceManager(member.role) ? (
                      <p className="text-sm font-semibold tabular-nums text-slate-900">
                        {balance.usedMinutes === null ? "Usage unavailable" : `${formatPortalUsageDuration(balance.usedMinutes)} used`}
                      </p>
                    ) : (
                      <p className="text-sm text-slate-400">Admin account</p>
                    )}
                    {canViewActivity ? (
                      <Link
                        href={teamHourActivityHref(member.id)}
                        prefetch={false}
                        aria-label={`View hour activity for ${member.name}`}
                        aria-current={activityMember?.id === member.id ? "true" : undefined}
                        className="mt-2 inline-flex text-sm font-semibold text-emerald-800 hover:underline"
                      >
                        View hour activity
                      </Link>
                    ) : null}
                  </div>
                  <div className="border-slate-200 lg:border-l lg:pl-4 lg:text-right">
                    <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400 lg:hidden">
                      Actions
                    </p>
                    <TeamMemberActions
                      memberId={member.id}
                      memberStatus={member.status}
                      canManage={canManageTeam}
                      readOnly={access.isPreviewMode}
                      isSelf={!access.isPreviewMode && member.id === access.user.id}
                    />
                  </div>
                </div>
                {activityMember?.id === member.id ? (
                  <TeamMemberHourActivity
                    memberId={member.id}
                    memberName={member.name}
                    activity={hourActivity}
                    balance={balance}
                    companyRemaining={companyRemaining}
                  />
                ) : null}
              </Fragment>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="team-invitations-heading" className="rounded-md border border-slate-200 bg-white p-6">
        <h3 id="team-invitations-heading" className="text-lg font-semibold text-slate-950">Team invitations</h3>
        <TeamInvitationTabs
          invite={
            <div className="max-w-xl">
              <p className="text-sm leading-6 text-slate-600">
                Add a teammate by reserving a seat and sending them access for this workspace.
              </p>
              <TeamInviteForm
                canManage={canManageTeam}
                readOnly={access.isPreviewMode}
                seatsAvailable={seatsAvailable}
                subscriberType={access.company.subscriberType || "brand"}
              />
            </div>
          }
          activity={
            inviteHistory.length ? (
              <TeamInviteHistory
                canManage={canManageTeam}
                readOnly={access.isPreviewMode}
                invites={inviteHistory.map((invite) => ({
                  id: invite.id,
                  invitedName: invite.invitedName,
                  invitedEmail: invite.invitedEmail,
                  invitedRole: invite.invitedRole,
                  invitedByName: inviteActorsById.get(invite.invitedByUserId)?.name || invite.invitedByUserId,
                  inviteUrl: access.isPreviewMode ? null : invite.inviteUrl,
                  deliveryStatus: invite.deliveryStatus,
                  deliveryMessage: access.isPreviewMode ? null : invite.deliveryMessage || null,
                  createdAt: formatDateTime(invite.createdAt),
                  lastSentAt: invite.lastSentAt ? formatDateTime(invite.lastSentAt) : null,
                }))}
              />
            ) : (
              <div className="rounded-md bg-slate-50 p-5 text-sm text-slate-600">
                No invite activity has been recorded for this account yet.
              </div>
            )
          }
        />
      </section>
    </div>
  );
}
