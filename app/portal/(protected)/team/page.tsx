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
  findPortalTeamInviteForMember,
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

const teamColumns = "xl:grid-cols-[minmax(172px,1.15fr)_minmax(95px,0.6fr)_minmax(130px,0.8fr)_minmax(66px,0.45fr)_minmax(210px,1.4fr)_minmax(110px,0.7fr)]";

export default async function TeamPage({
  searchParams,
}: {
  searchParams?: Promise<{ hoursFor?: string | string[]; hoursBefore?: string | string[] }>;
}) {
  const access = await requirePortalRole("client_admin", "/portal/team");
  const canManageTeam = isPortalWorkspaceManager(access.effectiveRole);
  const teamMembersQuery = getPortalTeamMembers(access.effectiveUser, access.company.id);
  const [params, teamMembers, usageAllowance, usageAllocations, inviteHistory, canViewActivity] = await Promise.all([
    searchParams,
    teamMembersQuery,
    getPortalUsageAllowanceByCompany(access.company.id),
    getPortalUsageAllocationsByCompany(access.company.id),
    canManageTeam
      ? getPortalTeamInvitesByCompany(access.company.id, teamMembersQuery.then((members) => members.filter((member) => member.status === "invited")))
      : Promise.resolve([]),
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
  const seatsAvailable = Math.max(0, access.subscription.seatsPurchased - access.subscription.seatsUsed);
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

  function invitationHref(inviteId?: string) {
    const query = new URLSearchParams({ invites: inviteId ? "activity" : "new" });
    if (activityMember) query.set("hoursFor", activityMember.id);
    if (activityMember && activityCursor) query.set("hoursBefore", activityCursor);
    if (inviteId) query.set("invite", inviteId);
    const target = inviteId ? `team-invite-${encodeURIComponent(inviteId)}` : "team-invitations";
    return `/portal/team?${query.toString()}#${target}`;
  }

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
              : "Manage workspace access and dashboard hours."
          }
          actions={
            <div className="flex flex-col items-start gap-1.5 sm:items-end">
              <Link
                href={invitationHref()}
                prefetch={false}
                aria-describedby="team-seats-available"
                className="inline-flex min-h-10 items-center rounded bg-emerald-800 px-4 text-sm font-semibold text-white hover:bg-emerald-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tealbrand-700"
              >
                Invite teammate
              </Link>
              <p id="team-seats-available" className="text-sm text-slate-600">
                {seatsAvailable} {seatsAvailable === 1 ? "seat" : "seats"} available
              </p>
            </div>
          }
        />
        <dl className="mt-5 flex flex-wrap gap-x-6 gap-y-2 border-t border-slate-200 pt-4 text-sm">
          <div className="flex items-baseline gap-2">
            <dt className="text-slate-600">Seats purchased</dt>
            <dd className="font-semibold tabular-nums text-slate-900">{access.subscription.seatsPurchased}</dd>
          </div>
          <div className="flex items-baseline gap-2">
            <dt className="text-slate-600">Active teammates</dt>
            <dd className="font-semibold tabular-nums text-slate-900">{activeCount}</dd>
          </div>
          <div className="flex items-baseline gap-2">
            <dt className="text-slate-600">Pending invites</dt>
            <dd className="font-semibold tabular-nums text-slate-900">{invitedCount}</dd>
          </div>
        </dl>
      </section>

      <section className="rounded-md border border-slate-200 bg-white p-6">
        <h3 id="team-members" className="text-lg font-semibold text-slate-950">Team members</h3>
        <div className="mt-5 overflow-x-auto rounded-md border border-slate-200 bg-white">
          <div className={`hidden gap-4 border-b border-slate-200 bg-slate-50/80 px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500 xl:grid ${teamColumns}`}>
            <span>Teammate</span>
            <span>Role</span>
            <span>Status</span>
            <span>Seat</span>
            <span>Hours</span>
            <span className="text-right">Actions</span>
          </div>
          {teamMembers.map((member) => {
            const balance = memberBalance(member.id);
            const canReceiveAllocation = member.role === "client_user" || member.role === "agency_user";
            const pendingInvite = member.status === "invited" ? findPortalTeamInviteForMember(inviteHistory, member) : undefined;
            const deliveryNeedsAttention = pendingInvite && pendingInvite.deliveryStatus !== "sent";
            const statusLabel = member.status === "invited"
              ? deliveryNeedsAttention ? "Delivery needs attention" : "Awaiting setup"
              : member.status === "active" ? "Active" : "Inactive";
            const statusClass = `inline-flex rounded-sm px-2 py-0.5 text-xs font-semibold ring-1 ${deliveryNeedsAttention
              ? "bg-amber-50 text-amber-900 ring-amber-200"
              : member.status === "invited" ? "bg-sky-50 text-sky-900 ring-sky-200" : "bg-slate-50 text-slate-700 ring-slate-200"}`;

            return (
              <Fragment key={member.id}>
                <div className={`grid gap-4 border-b border-slate-100 bg-white px-5 py-4 last:border-b-0 sm:grid-cols-2 xl:items-start ${teamColumns}`}>
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900">{member.name}</p>
                    <p className="truncate text-sm text-slate-600">{member.email}</p>
                  </div>
                  <div>
                    <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500 xl:hidden">
                      Role
                    </p>
                    <p className="text-sm capitalize text-slate-700">{member.role.replace("_", " ")}</p>
                  </div>
                  <div>
                    <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500 xl:hidden">
                      Status
                    </p>
                    {pendingInvite ? (
                      <Link
                        href={invitationHref(pendingInvite.id)}
                        prefetch={false}
                        aria-label={`${statusLabel} for ${member.name}. View invite activity`}
                        className={`${statusClass} underline underline-offset-2 hover:ring-current focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tealbrand-700`}
                      >
                        {statusLabel}
                      </Link>
                    ) : <span className={statusClass}>{statusLabel}</span>}
                  </div>
                  <div>
                    <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500 xl:hidden">
                      Seat
                    </p>
                    <p className="text-sm text-slate-500">
                      {member.status === "invited" ? "Reserved" : member.status === "active" ? "Assigned" : "Inactive"}
                    </p>
                  </div>
                  <div className="min-w-0">
                    <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500 xl:hidden">
                      Hours
                    </p>
                    {canReceiveAllocation ? (
                      <dl className="grid max-w-xs grid-cols-3 gap-2 tabular-nums">
                        <div>
                          <dt className="text-xs text-slate-600">Assigned</dt>
                          <dd className="text-sm font-semibold text-slate-900">
                            {balance.allocatedMinutes === null ? "Not set" : formatPortalUsageDuration(balance.allocatedMinutes)}
                          </dd>
                        </div>
                        {canViewActivity ? (
                          <>
                            <div>
                              <dt className="text-xs text-slate-600">Used</dt>
                              <dd className="text-sm font-semibold text-slate-900">
                                {balance.usedMinutes === null ? "Unavailable" : formatPortalUsageDuration(balance.usedMinutes)}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-xs text-slate-600">Remaining</dt>
                              <dd className="text-sm font-semibold text-emerald-900">
                                {balance.allocatedMinutes === null ? "Not set" : balance.remainingMinutes === null ? "Unavailable" : formatPortalUsageDuration(balance.remainingMinutes)}
                              </dd>
                            </div>
                          </>
                        ) : null}
                      </dl>
                    ) : canViewActivity && isPortalWorkspaceManager(member.role) ? (
                      <p className="text-sm font-semibold tabular-nums text-slate-900">
                        {balance.usedMinutes === null ? "Usage unavailable" : `${formatPortalUsageDuration(balance.usedMinutes)} used`}
                      </p>
                    ) : (
                      <p className="text-sm text-slate-400">Admin account</p>
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                      {canReceiveAllocation ? (
                        <TeamMemberUsageAllocation
                          userId={member.id}
                          memberName={member.name}
                          allocatedHours={usageAllocationsByUserId.get(member.id)?.allocatedHours ?? null}
                          canManage={canManageTeam}
                          readOnly={access.isPreviewMode}
                        />
                      ) : null}
                      {canViewActivity ? (
                        <Link
                          href={teamHourActivityHref(member.id)}
                          prefetch={false}
                          aria-label={`View hour activity for ${member.name}`}
                          aria-current={activityMember?.id === member.id ? "true" : undefined}
                          className="inline-flex text-sm font-semibold text-emerald-800 hover:underline"
                        >
                          View hour activity
                        </Link>
                      ) : null}
                    </div>
                  </div>
                  <div className="xl:text-right">
                    <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500 xl:hidden">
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
      </section>

      <section id="team-invitations" aria-labelledby="team-invitations-heading" className="scroll-mt-6 rounded-md border border-slate-200 bg-white p-6">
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
