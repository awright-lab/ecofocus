import { isPortalWorkspaceManager } from "@/lib/portal/data";
import type { PortalUser } from "@/lib/portal/types";
import { getServiceSupabase } from "@/lib/supabase/server";

const PAGE_SIZE = 25;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMESTAMP = /^((?!0000)\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/;

function readCursor(cursor?: string): [recordedAt: string, id: string] | null {
  if (!cursor || !/^[A-Za-z0-9_-]{1,150}$/.test(cursor)) return null;

  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length !== 2) return null;

    const [recordedAt, id] = value;
    if (typeof recordedAt !== "string" || typeof id !== "string" || !UUID.test(id)) return null;

    const calendarDate = TIMESTAMP.exec(recordedAt)?.[1];
    if (!calendarDate) return null;

    const day = new Date(`${calendarDate}T00:00:00Z`);
    if (!Number.isFinite(day.getTime()) || !day.toISOString().startsWith(calendarDate)) return null;

    // Keep PostgreSQL's original precision for the keyset comparison.
    return [recordedAt, id];
  } catch {
    return null;
  }
}

function quoteFilterValue(value: string) {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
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
  const workspaceId = quoteFilterValue(workspaceCompanyId);
  const workspace = `workspace_company_id.eq.${workspaceId},and(workspace_company_id.is.null,company_id.eq.${workspaceId})`;
  let scopedFilter = workspace;

  if (before) {
    const recordedAt = quoteFilterValue(before[0]);
    const id = quoteFilterValue(before[1]);
    const earlier = `event_at.lt.${recordedAt},and(event_at.eq.${recordedAt},id.lt.${id})`;
    scopedFilter = `and(or(${workspace}),or(${earlier}))`;
  }

  try {
    const { data, error } = await getServiceSupabase()
      .from("portal_usage_logs")
      .select("id,dashboard_name,event_at,minutes_tracked")
      .eq("user_id", memberId)
      .eq("event_type", "viewer_session")
      .eq("source", "portal_runtime")
      .gt("minutes_tracked", 0)
      .or(scopedFilter)
      .order("event_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(PAGE_SIZE + 1);

    if (error || !data) return null;

    const entries = data.slice(0, PAGE_SIZE).map((row) => ({
      id: String(row.id),
      dashboardName: String(row.dashboard_name),
      recordedAt: String(row.event_at),
      minutesTracked: Number(row.minutes_tracked),
    }));
    const last = entries.at(-1);
    const nextCursor = data.length > PAGE_SIZE && last
      ? Buffer.from(JSON.stringify([last.recordedAt, last.id]), "utf8").toString("base64url")
      : null;

    return { entries, nextCursor, hasCursor: Boolean(before) };
  } catch {
    return null;
  }
}
