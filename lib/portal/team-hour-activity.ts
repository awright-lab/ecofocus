import { isPortalWorkspaceManager } from "@/lib/portal/data";
import type { PortalUser } from "@/lib/portal/types";
import { getServiceSupabase } from "@/lib/supabase/server";

const PAGE_SIZE = 25;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMESTAMP = /^((?!0000)\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/;

function readTimeoutReason(value: unknown): "dashboard_expired" | "signin_expired" | "inactivity" | null {
  return value === "dashboard_expired" || value === "signin_expired" || value === "inactivity" ? value : null;
}

function readCursor(cursor?: string): [endedAt: string, id: string] | null {
  if (!cursor || !/^[A-Za-z0-9_-]{1,150}$/.test(cursor)) return null;

  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length !== 3 || value[0] !== "session") return null;

    const [, endedAt, id] = value;
    if (typeof endedAt !== "string" || typeof id !== "string" || !UUID.test(id)) return null;

    const calendarDate = TIMESTAMP.exec(endedAt)?.[1];
    if (!calendarDate) return null;

    const day = new Date(`${calendarDate}T00:00:00Z`);
    if (!Number.isFinite(day.getTime()) || !day.toISOString().startsWith(calendarDate)) return null;

    // Keep PostgreSQL's original precision for the keyset comparison.
    return [endedAt, id];
  } catch {
    return null;
  }
}

export async function canViewTeamHourActivity(user: PortalUser, workspaceCompanyId: string) {
  if (!workspaceCompanyId || !isPortalWorkspaceManager(user.role) ||
    user.status === "inactive" || user.status === "invited") return false;

  if (user.role === "support_admin" || (user.homeCompanyId || user.companyId) === workspaceCompanyId) return true;

  try {
    const { data, error } = await getServiceSupabase()
      .from("portal_workspace_memberships")
      .select("id")
      .eq("user_id", user.id)
      .eq("workspace_company_id", workspaceCompanyId)
      .eq("membership_role", "workspace_admin")
      .eq("visibility_scope", "full")
      .maybeSingle();

    return !error && Boolean(data);
  } catch {
    return false;
  }
}

export async function getTeamMemberHourActivity(workspaceCompanyId: string, memberId: string, cursor?: string) {
  const before = readCursor(cursor);

  try {
    const { data, error } = await getServiceSupabase().rpc("portal_team_hour_sessions_with_timeout", {
      p_workspace_company_id: workspaceCompanyId,
      p_user_id: memberId,
      p_before_ended_at: before?.[0] ?? null,
      p_before_id: before?.[1] ?? null,
    });

    if (error || !Array.isArray(data)) return null;

    const entries = data.slice(0, PAGE_SIZE).map((row) => ({
      id: String(row.id),
      dashboardName: String(row.dashboard_name),
      startedAt: String(row.started_at),
      endedAt: String(row.ended_at),
      minutesTracked: Number(row.minutes_tracked),
      timedOutAt: typeof row.timed_out_at === "string" ? row.timed_out_at : null,
      timeoutReason: readTimeoutReason(row.timeout_reason),
    }));
    const last = entries.at(-1);
    const nextCursor = data.length > PAGE_SIZE && last
      ? Buffer.from(JSON.stringify(["session", last.endedAt, last.id]), "utf8").toString("base64url")
      : null;

    return { entries, nextCursor, hasCursor: Boolean(before) };
  } catch {
    return null;
  }
}
