import { getDisplayrEnrollment, getDisplayrWorkspaceEnrollmentIds } from "@/lib/portal/displayr-enrollment";
import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getServiceSupabase } from "@/lib/supabase/server";
import { getDisplayrPermissionPlan } from "@/lib/portal/displayr-permission-store";
import { permissionPlan } from "@/lib/portal/displayr-permissions";
const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers });
export async function POST(req: NextRequest) {
  const secret = process.env.DISPLAYR_PERMISSION_SYNC_SECRET || "";
  const actual = Buffer.from(req.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (
    req.headers.has("origin") ||
    secret.length < 32 ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  )
    return json({ error: "Denied" }, 401);
  const userIds = [
    process.env.DISPLAYR_GATEWAY_MANAGED_USER_IDS,
    process.env.DISPLAYR_PROVISIONING_ENABLED === "true"
      ? process.env.DISPLAYR_PROVISIONING_USER_IDS
      : "",
  ]
    .filter(Boolean)
    .join(",")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request" }, 400);
  }
  const db = getServiceSupabase();
  try {
    if (body.operation === "claim") {
      if (process.env.DISPLAYR_GATEWAY_ENABLED !== "true") return json({ job: null });
      const workspaceUserIds = await getDisplayrWorkspaceEnrollmentIds();
      // Keep reconciling previously managed identities after allowlist removal,
      // including portal deletion, so access removal is not silently abandoned.
      const prior: { user_id: string; next_attempt_at: string }[] = [];
      for (let offset = 0; ; offset += 1000) {
        const page = await db
          .from("portal_displayr_permission_sync")
          .select("user_id,next_attempt_at")
          .order("user_id")
          .range(offset, offset + 999);
        if (page.error) throw new Error();
        prior.push(...page.data);
        if (page.data.length < 1000) break;
      }
      let enrolled = userIds;
      if (userIds.includes("*")) {
        enrolled = [];
        for (let offset = 0; ; offset += 1000) {
          const page = await db
            .from("portal_users")
            .select("id")
            .order("id")
            .range(offset, offset + 999);
          if (page.error) throw new Error();
          enrolled.push(...page.data.map((user) => user.id));
          if (page.data.length < 1000) break;
        }
      }
      const due = new Map(
        prior.map((state) => [
          state.user_id,
          Date.parse(state.next_attempt_at),
        ]),
      );
      const candidates = [
        ...new Set([...enrolled, ...workspaceUserIds, ...due.keys()]),
      ].sort((a, b) => (due.get(a) || 0) - (due.get(b) || 0));
      for (const userId of candidates) {
        const { managed, gateway } = await getDisplayrEnrollment(userId, workspaceUserIds);
        if (!managed && (gateway || !due.has(userId))) continue;
        // A formerly managed viewer still needs a job to remove its groups.
        const plan = managed
          ? await getDisplayrPermissionPlan(userId)
          : permissionPlan({ userId, assignments: [] });
        const claim = await db.rpc("portal_displayr_claim_permissions", {
          p_user_id: userId,
          p_revision: plan.revision,
          p_viewer_key:
            typeof body.viewerKeys?.[userId] === "string" &&
            /^[a-f0-9]{64}$/.test(body.viewerKeys[userId])
              ? body.viewerKeys[userId]
              : null,
        });
        if (claim.error) throw new Error();
        if (claim.data)
          return json({
            job: {
              userId,
              revision: plan.revision,
              groupIds: plan.groupIds,
              blocked: plan.blocked,
              leaseId: claim.data,
            },
          });
      }
      return json({ job: null });
    }
    if (
      body.operation === "complete" &&
      typeof body.userId === "string" &&
      /^[a-f0-9]{64}$/.test(body.revision) &&
      /^[a-f0-9-]{36}$/.test(body.leaseId)
    ) {
      const { managed, gateway } = await getDisplayrEnrollment(body.userId);
      const plan = managed
        ? await getDisplayrPermissionPlan(body.userId)
        : permissionPlan({ userId: body.userId, assignments: [] });
      const reasons = new Set([
        "viewer_missing",
        "administrator_unavailable",
        "group_update_failed",
        "group_readback_failed",
        "mapping_required",
      ]);
      const stages = new Set([
        "administrator_login",
        "browser_setup",
        "account_page",
        "viewer_lookup",
        "edit_page",
        "edit_form",
        "group_submission",
        "group_readback",
      ]);
      const stale = plan.revision !== body.revision || (!managed && gateway);
      const verified = !stale && !plan.blocked && body.verified === true;
      const result = await db.rpc("portal_displayr_finish_permissions", {
        p_user_id: body.userId,
        p_revision: body.revision,
        p_lease_id: body.leaseId,
        p_status: stale ? "pending" : verified ? "verified" : "needs_attention",
        p_reason: stale
          ? "assignments_changed"
          : plan.blocked
            ? "mapping_required"
            : verified
              ? null
              : reasons.has(body.reason)
                ? body.reason === "group_update_failed" &&
                  stages.has(body.stage)
                  ? `${body.reason}:${body.stage}`
                  : body.reason
                : "group_update_failed",
      });
      if (result.error) throw new Error();
      if (result.data === true && !stale && !plan.blocked &&
        body.reason === "group_update_failed" && ["edit_form", "group_readback"].includes(body.stage) &&
        ["edit_url", "identity_controls", "email_mismatch", "company_mismatch", "group_control",
          "group_selection", "privileged_groups", "group_options", "write_method", "write_action",
          "write_controls", "form_check_failed"].includes(body.formReason)) {
        console.warn("[displayr-permissions] viewer form check failed", { stage: body.stage, reason: body.formReason });
      }
      return json({ accepted: result.data === true });
    }
    return json({ error: "Invalid operation" }, 400);
  } catch {
    return json({ error: "Permission synchronization unavailable" }, 503);
  }
}
