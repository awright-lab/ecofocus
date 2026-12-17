import { NextRequest, NextResponse } from "next/server";
import { getPortalAccessContext } from "@/lib/portal/auth";
import { isDashboardSessionId } from "@/lib/portal/dashboard-session";
import { getPortalDashboardsForUser } from "@/lib/portal/data";
import { hasPortalWriteOrigin } from "@/lib/portal/host";
import { getServiceSupabase } from "@/lib/supabase/server";

const MAX_BODY_BYTES = 2048;
const MAX_OVERDUE_MS = 30 * 24 * 60 * 60 * 1000;
const BODY_FIELDS = new Set(["dashboardId", "workspaceCompanyId", "dashboardSessionId", "overdueMs"]);
const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet" };

function rejected(status: number) {
  return NextResponse.json({ accepted: false }, { status, headers });
}

export async function POST(req: NextRequest) {
  if (!hasPortalWriteOrigin(req)) return rejected(403);
  if (!/^application\/json(?:;|$)/i.test(req.headers.get("content-type") || "")) return rejected(415);

  let body;
  try {
    const reader = req.body?.getReader();
    if (!reader) return rejected(400);

    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return rejected(413);
      }
      chunks.push(value);
    }
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return rejected(400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body) ||
    Object.keys(body).some((key) => !BODY_FIELDS.has(key))) return rejected(400);

  const { dashboardId, workspaceCompanyId, dashboardSessionId, overdueMs } = body;
  if (typeof dashboardId !== "string" || !dashboardId || dashboardId.length > 200 ||
    typeof workspaceCompanyId !== "string" || !workspaceCompanyId || workspaceCompanyId.length > 200 ||
    !isDashboardSessionId(dashboardSessionId) || !Number.isSafeInteger(overdueMs) ||
    overdueMs < 0 || overdueMs > MAX_OVERDUE_MS) return rejected(400);

  const timedOutAt = new Date(Date.now() - overdueMs).toISOString();

  try {
    const access = await getPortalAccessContext();
    if (!access?.session) return rejected(401);
    if (access.isPreviewMode || access.user.role === "support_admin" || access.company.id !== workspaceCompanyId) {
      return rejected(403);
    }

    const dashboards = await getPortalDashboardsForUser(access.effectiveUser, access.company.id);
    const dashboard = dashboards.find((item) => item.id === dashboardId);
    if (!dashboard) return rejected(403);

    const { error } = await getServiceSupabase().from("portal_dashboard_session_timeouts").upsert({
      workspace_company_id: access.company.id,
      user_id: access.user.id,
      dashboard_id: dashboard.id,
      dashboard_session_id: dashboardSessionId.toLowerCase(),
      timed_out_at: timedOutAt,
      reason: "inactivity",
    }, { onConflict: "workspace_company_id,user_id,dashboard_id,dashboard_session_id", ignoreDuplicates: true });

    return error ? rejected(503) : NextResponse.json({ accepted: true }, { headers });
  } catch {
    return rejected(503);
  }
}
