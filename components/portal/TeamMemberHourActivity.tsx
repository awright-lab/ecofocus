import Link from "next/link";
import { formatPortalUsageDuration } from "@/lib/portal/data";
import { DASHBOARD_IDLE_TIMEOUT_MINUTES } from "@/lib/portal/dashboard-session";
import type { getTeamMemberHourActivity } from "@/lib/portal/team-hour-activity";

const sessionDateTime = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

const timeoutLabels = {
  dashboard_expired: "Dashboard timed out",
  signin_expired: "Sign-in timed out",
  inactivity: "Timed out due to inactivity",
};

function formatTrackedTime(totalMinutes: number) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (!hours) return `${minutes}m`;
  return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
}

export function teamHourActivityHref(memberId: string, cursor?: string) {
  const params = new URLSearchParams({ hoursFor: memberId });
  if (cursor) params.set("hoursBefore", cursor);
  return `/portal/team?${params.toString()}#team-hour-activity`;
}

export function TeamMemberHourActivity({
  memberId,
  memberName,
  activity,
  balances,
}: {
  memberId: string;
  memberName: string;
  activity: Awaited<ReturnType<typeof getTeamMemberHourActivity>>;
  balances: {
    label: string;
    balance: { allocatedMinutes: number | null; usedMinutes: number | null; remainingMinutes: number | null };
    companyRemaining: string;
  }[];
}) {
  return (
    <section
      id="team-hour-activity"
      aria-labelledby="team-hour-activity-heading"
      className="scroll-mt-6 border-b border-slate-200 bg-slate-50 px-5 py-5 last:border-b-0"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h4 id="team-hour-activity-heading" className="font-semibold text-slate-950">
          Hour activity for {memberName}
        </h4>
        <Link
          href="/portal/team#team-members"
          prefetch={false}
          className="text-sm font-medium text-slate-600 hover:underline"
        >
          Close activity
        </Link>
      </div>
      {balances.map(({ label, balance, companyRemaining }) => {
        const remaining = balance.remainingMinutes === null ? "Unavailable" : formatPortalUsageDuration(balance.remainingMinutes);
        const totals = [
          ["Allocated", balance.allocatedMinutes === null ? "No allocation" : formatPortalUsageDuration(balance.allocatedMinutes)],
          ["Teammate hours used", balance.usedMinutes === null ? "Unavailable" : formatPortalUsageDuration(balance.usedMinutes)],
          ["Teammate hours remaining", balance.allocatedMinutes === null ? "No allocation" : remaining],
          ["Company hours remaining", companyRemaining],
        ];
        return (
          <div key={label} className="mt-4">
            <h5 className="text-sm font-semibold text-slate-950">{label}</h5>
            <dl className="mt-2 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {totals.map(([metric, value]) => (
                <div key={metric} className="rounded border border-slate-200 bg-white px-3 py-2.5">
                  <dt className="text-xs text-slate-600">{metric}</dt>
                  <dd className="mt-1 font-semibold tabular-nums text-slate-950">{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        );
      })}
      {activity === null ? (
        <p className="mt-3 text-sm text-slate-600">Hour activity couldn’t be loaded. Try again shortly.</p>
      ) : activity.entries.length === 0 ? (
        <p className="mt-3 text-sm text-slate-600">
          {activity.hasCursor ? "No older sessions were found." : "No dashboard time has been recorded in this workspace."}
        </p>
      ) : (
        <>
          <p className="mt-4 text-xs text-slate-600">The current dashboard inactivity cutoff is {DASHBOARD_IDLE_TIMEOUT_MINUTES} minutes. Tracked time comes from recorded usage.</p>
          <div className="mt-2 overflow-x-auto rounded border border-slate-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th scope="col" className="px-3 py-2.5">Session (UTC)</th>
                  <th scope="col" className="px-3 py-2.5">Dashboard</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Tracked time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activity.entries.map((entry) => {
                  const timeoutAt = entry.timedOutAt ? Date.parse(entry.timedOutAt) : null;
                  const startAt = Date.parse(entry.startedAt);
                  const overlaps = entry.minutesTracked * 60_000 > Date.parse(entry.endedAt) - startAt + 1000;
                  // A sleeping tab may send its last usage checkpoint after the cutoff.
                  const displayStart = timeoutAt !== null && startAt > timeoutAt
                    ? new Date(timeoutAt - entry.minutesTracked * 60_000)
                    : new Date(startAt);

                  return (
                    <tr key={entry.id}>
                      <td className="px-3 py-2.5 text-slate-600">
                        <time dateTime={displayStart.toISOString()}>{sessionDateTime.format(displayStart)}</time>
                        {entry.timedOutAt && entry.timeoutReason ? (
                          <span className="block text-xs font-semibold text-amber-800">
                            {timeoutLabels[entry.timeoutReason]} <time dateTime={entry.timedOutAt}>
                              {sessionDateTime.format(new Date(entry.timedOutAt))}
                            </time>
                          </span>
                        ) : (
                          <span className="block text-xs">
                            Through <time dateTime={entry.endedAt}>{sessionDateTime.format(new Date(entry.endedAt))}</time>
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-medium text-slate-900">{entry.dashboardName}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right font-medium tabular-nums text-slate-900">
                        {formatTrackedTime(entry.minutesTracked)}
                        {overlaps ? <span className="block text-xs text-amber-800">Overlapping records</span> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      {activity && (activity.hasCursor || activity.nextCursor) ? (
        <nav aria-label="Hour activity history" className="mt-4 flex flex-wrap gap-3 text-sm font-semibold text-emerald-800">
          {activity.hasCursor ? (
            <Link href={teamHourActivityHref(memberId)} prefetch={false} className="hover:underline">
              Latest sessions
            </Link>
          ) : null}
          {activity.nextCursor ? (
            <Link
              href={teamHourActivityHref(memberId, activity.nextCursor)}
              prefetch={false}
              className="hover:underline"
            >
              Older sessions
            </Link>
          ) : null}
        </nav>
      ) : null}
    </section>
  );
}
