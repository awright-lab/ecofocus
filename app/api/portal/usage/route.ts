import { NextRequest, NextResponse } from "next/server";
import { getPortalAccessContext } from "@/lib/portal/auth";
import { isDashboardSessionId } from "@/lib/portal/dashboard-session";
import { readDashboardUsageSession } from "@/lib/portal/dashboard-usage-session";
import {
  formatPortalUsageDuration,
  getPortalBilledUsageMinutes,
  getPortalDashboardsForUser,
  getPortalUsageAllowanceByCompany,
  getPortalUsageLogsForAdmin,
  getPortalTeamMembersByCompany,
} from "@/lib/portal/data";
import { sendPortalUsageLimitWarningEmail } from "@/lib/portal/email";
import { getServiceSupabase } from "@/lib/supabase/server";
import type { PortalUsageLogEvent } from "@/lib/portal/types";
import { getDashboardUsagePool, requiresDemoAllocation } from "@/lib/portal/usage-pool";

const NOINDEX_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
};
const USAGE_WARNING_THRESHOLD = 85;

type UsageBody = {
  dashboardId?: string;
  dashboardName?: string;
  workspaceCompanyId?: string;
  dashboardSessionId?: string;
  eventType?: PortalUsageLogEvent;
  minutesTracked?: number; // Cumulative for Demo sessions and incremental for Licensed sessions.
  notes?: string;
};

function asJson(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NOINDEX_HEADERS });
}

export async function POST(req: NextRequest) {
  const access = await getPortalAccessContext();
  if (!access) {
    return asJson({ error: "Unauthorized" }, 401);
  }
  if (access.isPreviewMode) {
    return asJson({ ok: true, persisted: false, preview: true, message: "Preview sessions do not create usage events." });
  }

  let body: UsageBody;
  try {
    body = (await req.json()) as UsageBody;
    if (!body || typeof body !== "object" || Array.isArray(body)) return asJson({ error: "Invalid body" }, 400);
  } catch {
    return asJson({ error: "Invalid body" }, 400);
  }

  const dashboardId = String(body.dashboardId || "").trim();
  const eventType = body.eventType;
  const minutesTracked = Number(body.minutesTracked || 0);

  if (!dashboardId || !eventType) {
    return asJson({ error: "dashboardId and eventType are required." }, 400);
  }

  const { dashboardSessionId, workspaceCompanyId } = body;
  if (dashboardSessionId !== undefined && (eventType !== "viewer_session" || !isDashboardSessionId(dashboardSessionId))) {
    return asJson({ error: "Invalid dashboard session ID." }, 400);
  }
  if ((dashboardSessionId !== undefined || workspaceCompanyId !== undefined) && workspaceCompanyId !== access.company.id) {
    return asJson({ error: "Dashboard usage does not match the active workspace." }, 403);
  }

  const allowedDashboard = (await getPortalDashboardsForUser(access.effectiveUser, access.company.id)).find((dashboard) => dashboard.id === dashboardId);
  if (!allowedDashboard) {
    return asJson({ error: "Dashboard not available for this user." }, 403);
  }
  if (access.user.role === "support_admin") return asJson({ ok: true, persisted: false });

  const sessionId = dashboardSessionId?.toLowerCase();
  try {
    const session = sessionId ? await readDashboardUsageSession({
      workspaceCompanyId: access.company.id,
      userId: access.user.id,
      dashboardId: allowedDashboard.id,
      sessionId,
    }) : null;
    const pool = session?.pool ?? getDashboardUsagePool(allowedDashboard.accessTag);
    const billingCompanyId = pool === "demo" ? access.company.id : access.billingCompany.id;
    if (session && session.billingCompanyId !== billingCompanyId) {
      return asJson({ error: "Dashboard usage does not match the active allowance." }, 403);
    }
    if (pool === "demo" && (!session || !sessionId || eventType !== "viewer_session" ||
      !Number.isSafeInteger(minutesTracked) || minutesTracked <= 0 || minutesTracked > 2_147_483_647)) {
      return asJson({ error: "Reopen the dashboard to track demo hours." }, 409);
    }

    const admin = getServiceSupabase();
    let usageExhausted = false;
    if (pool === "demo") {
      const { data, error } = await admin.rpc("portal_record_demo_usage", {
        p_workspace_company_id: access.company.id,
        p_billing_company_id: billingCompanyId,
        p_user_home_company_id: access.homeCompany.id,
        p_user_id: access.user.id,
        p_dashboard_id: allowedDashboard.id,
        p_dashboard_name: allowedDashboard.name,
        p_session_id: sessionId,
        p_minutes: minutesTracked,
        p_requires_allocation: requiresDemoAllocation(access.effectiveRole),
      });
      if (error) throw error;
      const result = Array.isArray(data) ? data[0] : null;
      if (typeof result?.usage_exhausted !== "boolean") throw new Error("Demo hours result unavailable");
      usageExhausted = result.usage_exhausted;
    } else {
      const { error } = await admin.from("portal_usage_logs").insert({
        user_id: access.user.id,
        company_id: billingCompanyId,
        workspace_company_id: access.company.id,
        billing_company_id: billingCompanyId,
        user_home_company_id: access.homeCompany.id,
        dashboard_id: allowedDashboard.id,
        dashboard_name: allowedDashboard.name,
        event_type: eventType,
        event_at: new Date().toISOString(),
        minutes_tracked: Number.isFinite(minutesTracked) ? minutesTracked : 0,
        source: "portal_runtime",
        usage_pool: pool,
        notes: typeof body.notes === "string" ? body.notes : null,
        ...(sessionId ? { metadata: { dashboardSessionId: sessionId } } : {}),
      });
      if (error) throw error;
    }

    try {
      const company = pool === "demo" ? access.company : access.billingCompany;
      const warningId = pool === "demo" ? `usage-limit-warning:${billingCompanyId}:demo` : `usage-limit-warning:${billingCompanyId}`;
      const allowance = await getPortalUsageAllowanceByCompany(billingCompanyId, pool);
      const billedUsage = allowance && allowance.annualHoursLimit > 0
        ? await getPortalBilledUsageMinutes(billingCompanyId, allowance, pool)
        : null;

      if (allowance && billedUsage) {
        const hasAllowanceWindow = Boolean(allowance.periodStart && allowance.periodEnd);
        const usedMinutes = allowance.hoursUsed * 60 + billedUsage.totalMinutes;
        const annualMinutes = allowance.annualHoursLimit * 60;
        const utilizationPct = Math.min(100, Math.round((usedMinutes / annualMinutes) * 100));

        if (utilizationPct >= USAGE_WARNING_THRESHOLD) {
          const warningLogs = await getPortalUsageLogsForAdmin({
            companyId: billingCompanyId,
            dashboardId: warningId,
            usagePool: pool,
            ...(hasAllowanceWindow
              ? {
                  startAt: `${allowance.periodStart}T00:00:00Z`,
                  endAt: `${allowance.periodEnd}T23:59:59Z`,
                }
              : {}),
            limit: 1,
          });

          if (!warningLogs.length) {
            const teamMembers = await getPortalTeamMembersByCompany(billingCompanyId);
            const adminRecipients = teamMembers
              .filter(
                (member) =>
                  (member.role === "client_admin" || member.role === "agency_admin") &&
                  member.status === "active",
              )
              .map((member) => member.email);

            if (adminRecipients.length) {
              const minutesRemaining = Math.max(annualMinutes - usedMinutes, 0);
              const periodLabel =
                allowance.periodStart && allowance.periodEnd
                  ? `${allowance.periodStart} to ${allowance.periodEnd}`
                  : null;

              await sendPortalUsageLimitWarningEmail({
                to: adminRecipients,
                companyName: company.name,
                usagePool: pool,
                hoursRemainingDisplay: formatPortalUsageDuration(minutesRemaining),
                annualHoursLimit: allowance.annualHoursLimit,
                utilizationPct,
                periodLabel,
              });

              await admin.from("portal_usage_logs").insert({
                user_id: access.user.id,
                company_id: billingCompanyId,
                workspace_company_id: access.company.id,
                billing_company_id: billingCompanyId,
                user_home_company_id: access.homeCompany.id,
                dashboard_id: warningId,
                dashboard_name: "Usage limit warning",
                event_type: "allowance_warning",
                event_at: new Date().toISOString(),
                minutes_tracked: 0,
                source: "portal_runtime",
                usage_pool: pool,
                notes: "Automated usage warning sent to client admins.",
                metadata: {
                  utilizationPct,
                  annualHoursLimit: allowance.annualHoursLimit,
                },
              });
            }
          }
        }
      }
    } catch (warningError) {
      console.warn("[api/portal/usage] Usage warning email failed.", {
        error: warningError instanceof Error ? warningError.message : String(warningError),
      });
    }

    return asJson({ ok: true, persisted: true, usageExhausted });
  } catch (error) {
    console.warn("[api/portal/usage] Usage log persistence not configured.", {
      error: error instanceof Error ? error.message : String(error),
      dashboardId,
    });
    return asJson({ ok: false, persisted: false, error: "Could not record dashboard hours." }, 503);
  }
}
