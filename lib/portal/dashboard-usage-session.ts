import { getServiceSupabase } from "@/lib/supabase/server";
import { isUsagePool, type UsagePool } from "@/lib/portal/usage-pool";

type DashboardUsageScope = {
  workspaceCompanyId: string;
  userId: string;
  dashboardId: string;
  sessionId: string;
};

export async function registerDashboardUsageSession(
  scope: DashboardUsageScope,
  billingCompanyId: string,
  pool: UsagePool,
) {
  const { data, error } = await getServiceSupabase().rpc("portal_dashboard_usage_pool", {
    p_workspace_company_id: scope.workspaceCompanyId,
    p_billing_company_id: billingCompanyId,
    p_user_id: scope.userId,
    p_dashboard_id: scope.dashboardId,
    p_session_id: scope.sessionId,
    p_usage_pool: pool,
  });
  if (error) throw error;
  return isUsagePool(data) ? data : null;
}

export async function readDashboardUsageSession(scope: DashboardUsageScope) {
  const { data, error } = await getServiceSupabase()
    .from("portal_dashboard_usage_sessions")
    .select("usage_pool,billing_company_id")
    .eq("workspace_company_id", scope.workspaceCompanyId)
    .eq("user_id", scope.userId)
    .eq("dashboard_id", scope.dashboardId)
    .eq("session_id", scope.sessionId)
    .maybeSingle();
  if (error) throw error;
  if (!isUsagePool(data?.usage_pool) || typeof data.billing_company_id !== "string") return null;
  return { pool: data.usage_pool, billingCompanyId: data.billing_company_id };
}
