import { getServiceSupabase } from "@/lib/supabase/server";
import {
  isAutomaticDisplayrUser,
  isDisplayrGatewayPilotUser,
  isDisplayrManagedUser,
  isLegacyDisplayrPilotUser,
} from "./displayr-gateway-config";

function workspaceEnrollmentEnabled() {
  return process.env.DISPLAYR_GATEWAY_ENABLED === "true" &&
    process.env.DISPLAYR_PROVISIONING_ENABLED === "true";
}

export async function getDisplayrWorkspaceEnrollmentIds() {
  const users = new Set<string>();
  if (!workspaceEnrollmentEnabled() || isLegacyDisplayrPilotUser("*")) return users;
  const db = getServiceSupabase();
  const limit = 500;
  for (let offset = 0; ; offset += limit) {
    const { data, error } = await db.rpc("portal_displayr_enrolled_workspace_users", { p_user_id: null })
      .order("user_id")
      .range(offset, offset + limit - 1);
    if (error || !Array.isArray(data)) throw new Error("Displayr workspace enrollment is unavailable.");
    for (const row of data) users.add(row.user_id);
    if (data.length < limit) return users;
  }
}

export async function getDisplayrEnrollment(userId: string, workspaceUserIds?: ReadonlySet<string>) {
  const configuredManaged = isDisplayrManagedUser(userId);
  let workspaceApproved = false;
  if (userId && workspaceEnrollmentEnabled() &&
    !isAutomaticDisplayrUser(userId) && !isLegacyDisplayrPilotUser(userId)) {
    if (workspaceUserIds) {
      workspaceApproved = workspaceUserIds.has(userId);
    } else {
      const { data, error } = await getServiceSupabase().rpc("portal_displayr_enrolled_workspace_users", {
        p_user_id: userId,
      });
      if (error || !Array.isArray(data)) {
        if (!configuredManaged) throw new Error("Displayr workspace enrollment is unavailable.");
      } else {
        workspaceApproved = data.some((row) => row.user_id === userId);
      }
    }
  }
  return {
    automatic: isAutomaticDisplayrUser(userId, workspaceApproved),
    managed: isDisplayrManagedUser(userId, workspaceApproved),
    gateway: isDisplayrGatewayPilotUser(userId, workspaceApproved),
  };
}

export async function hasDisplayrManagedHistory(userId: string) {
  if (process.env.DISPLAYR_GATEWAY_ENABLED !== "true") return false;
  const db = getServiceSupabase();
  const [permission, provisioning] = await Promise.all([
    db.from("portal_displayr_permission_sync").select("user_id").eq("user_id", userId).maybeSingle(),
    db.from("portal_displayr_provisioning").select("user_id").eq("user_id", userId).maybeSingle(),
  ]);
  if (permission.error || provisioning.error) throw new Error("Displayr enrollment history is unavailable.");
  return Boolean(permission.data || provisioning.data);
}
