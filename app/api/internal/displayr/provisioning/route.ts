import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getServiceSupabase } from "@/lib/supabase/server";
import { getDisplayrWorkspaceEnrollmentIds } from "@/lib/portal/displayr-enrollment";
import {
  ensureProvisioning,
  openProvisioningCredential,
  provisioningEligible,
  provisioningEnabled,
} from "@/lib/portal/displayr-provisioning-store";
import {
  getDisplayrPermissionPlan,
  getDisplayrPermissionState,
} from "@/lib/portal/displayr-permission-store";
import { permissionStatus } from "@/lib/portal/displayr-permissions";
import { getProvisioningMailboxReader } from "@/lib/portal/displayr-mailbox-reader";
import { MailboxReadError } from "@/lib/portal/displayr-gmail";
import { InvitationVerificationError } from "@/lib/portal/displayr-invitation-message";
import {
  invitationRepairReason,
  invitationRepairWindowMs,
  invitationRepairWindowOpen,
  matchesInvitationRepair,
  parseInvitationRepair,
} from "@/lib/portal/displayr-invitation-repair";
const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};
const json = (value: unknown, status = 200) =>
  NextResponse.json(value, { status, headers });

const inspectionEnums = {
  stage: new Set([
    "administrator_browser",
    "directory",
    "open_form",
    "form_hydration",
    "prepare_form",
    "form_snapshot",
    "save_capture",
    "captured",
  ]),
  directoryStatus: new Set(["absent", "invited", "active", "ambiguous", "unknown"]),
  encoding: new Set(["form", "multipart", "json", "other"]),
  transport: new Set(["document", "xhr", "fetch", "other"]),
};
const inspectionFlags = [
  "bodyParsed",
  "companyMatches",
  "emailMatches",
  "namePresent",
  "userTypePresent",
  "groupFieldPresent",
  "groupRequired",
  "ajaxReady",
  "selectedGroupMatches",
  "duplicatesSafe",
  "csrfFieldPresent",
  "csrfHeaderPresent",
  "csrfCookiePresent",
  "csrfCookieAttached",
  "xhr",
];

function sanitizeInvitationInspection(report: unknown) {
  if (!report || typeof report !== "object" || Array.isArray(report)) return null;
  const input = report as Record<string, unknown>;
  if (!Object.hasOwn(input, "stage")) return null;

  const safe: Record<string, string | number | boolean> = {};
  for (const [key, allowed] of Object.entries(inspectionEnums)) {
    if (!Object.hasOwn(input, key)) continue;
    const value = input[key];
    if (typeof value !== "string" || !allowed.has(value)) return null;
    safe[key] = value;
  }
  for (const key of inspectionFlags) {
    if (!Object.hasOwn(input, key)) continue;
    const value = input[key];
    if (typeof value !== "boolean") return null;
    safe[key] = value;
  }
  for (const key of ["groupCount", "initialGroupCount"]) {
    if (!Object.hasOwn(input, key)) continue;
    const value = input[key];
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > 1000
    ) return null;
    safe[key] = value;
  }
  if (Object.hasOwn(input, "bootstrapStatus")) {
    const status = input.bootstrapStatus;
    if (typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 599) return null;
    safe.bootstrapStatus = status;
  }
  return safe;
}

function shouldInspectInvitationDelivery(row: {
  stage: string;
  reason: string | null;
  created_at: string;
  invite_attempted_at: string | null;
  recovery_requested_at: string | null;
  recovery_invite_attempted_at: string | null;
  activation_attempted_at: string | null;
  displayr_user_id: string | null;
}) {
  const now = Date.now();
  return row.stage === "invitation_pending" && row.reason === null &&
    row.invite_attempted_at !== null && now - Date.parse(row.invite_attempted_at) >= 5 * 60_000 &&
    now - Date.parse(row.created_at) < invitationRepairWindowMs &&
    row.recovery_requested_at === null && row.recovery_invite_attempted_at === null &&
    row.activation_attempted_at === null && row.displayr_user_id === null;
}

function automaticInvitationRepairOpen(row: Parameters<typeof shouldInspectInvitationDelivery>[0]) {
  return row.stage === "invitation_pending" && row.invite_attempted_at !== null &&
    row.recovery_requested_at !== null && Date.now() - Date.parse(row.recovery_requested_at) < invitationRepairWindowMs &&
    row.recovery_invite_attempted_at === null && row.activation_attempted_at === null && row.displayr_user_id === null;
}

export async function POST(req: NextRequest) {
  const secret = process.env.DISPLAYR_PERMISSION_SYNC_SECRET || "",
    actual = Buffer.from(req.headers.get("authorization") || ""),
    expected = Buffer.from(`Bearer ${secret}`);
  if (
    req.headers.has("origin") ||
    secret.length < 32 ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  )
    return json({ error: "Denied" }, 401);
  if (!provisioningEnabled())
    return json({ error: "Provisioning disabled" }, 503);
  try {
    const raw = await req.text();
    if (raw.length > 64000) return json({ error: "Invalid request" }, 413);
    const body = JSON.parse(raw),
      db = getServiceSupabase();
    if (body.operation === "credentials") {
      const records = [];
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await db
          .from("portal_displayr_provisioning")
          .select("user_id,email,credential_ciphertext,displayr_user_id")
          .in("stage", ["credentials_verified", "ready"])
          .order("user_id")
          .range(offset, offset + 499);
        if (error) throw Error();
        for (const row of data || []) {
          if (!row.displayr_user_id) throw Error();
          records.push({
            userId: row.user_id,
            ...openProvisioningCredential(row),
            displayrUserId: row.displayr_user_id,
          });
        }
        if ((data || []).length < 500) break;
      }
      return json({ records });
    }
    if (body.operation === "claim") {
      if (
        !Array.isArray(body.existingUserIds) ||
        body.existingUserIds.length > 5000 ||
        body.existingUserIds.some((id: unknown) => typeof id !== "string")
      )
        return json({ error: "Invalid request" }, 400);
      const excluded = new Set(body.existingUserIds);
      const workspaceUserIds = await getDisplayrWorkspaceEnrollmentIds();
      for (let offset = 0; ; offset += 100) {
        const { data, error } = await db
          .from("portal_users")
          .select("id,name")
          .eq("status", "active")
          .neq("role", "support_admin")
          .order("id")
          .range(offset, offset + 99);
        if (error) throw Error();
        for (const user of data || []) {
          // Startup-configured viewers already exist and must never be recreated.
          if (excluded.has(user.id) || !(await provisioningEligible(user.id, undefined, workspaceUserIds)))
            continue;
          await ensureProvisioning(user.id);
          const claim = await db.rpc("portal_displayr_claim_provisioning", {
            p_user_id: user.id,
          });
          if (claim.error) throw Error();
          if (!claim.data) continue;
          const { data: row, error: readError } = await db
            .from("portal_displayr_provisioning")
            .select("*")
            .eq("user_id", user.id)
            .eq("lease_id", claim.data)
            .single();
          if (readError || !row) throw Error();
          const inspectTracedInvitation = row.stage === "invitation_pending" &&
            row.reason === "invitation_trace_attempted";
          const inspectInvitationForm = inspectTracedInvitation ||
            (workspaceUserIds.has(user.id) && shouldInspectInvitationDelivery(row));
          const repair = parseInvitationRepair(row.reason);
          const requestedRepair = repair?.stage === "requested" && (invitationRepairWindowOpen(row) ||
            (workspaceUserIds.has(user.id) && automaticInvitationRepairOpen(row))) ? repair : null;
          const inspectionPlan = inspectInvitationForm || requestedRepair
            ? await getDisplayrPermissionPlan(user.id).catch(() => null)
            : null;
          const invitationInspectionGroupId = inspectInvitationForm && inspectionPlan && !inspectionPlan.blocked &&
            inspectionPlan.groupIds.length === 1 ? inspectionPlan.groupIds[0] : null;
          const invitationRepair = requestedRepair && inspectionPlan && matchesInvitationRepair(inspectionPlan, requestedRepair)
            ? { groupId: requestedRepair.groupId, revision: requestedRepair.revision }
            : null;
          return json({
            job: {
              userId: user.id,
              fullName:
                typeof user.name === "string" && user.name.trim()
                  ? user.name.trim().slice(0, 200)
                  : "EcoFocus portal viewer",
              leaseId: claim.data,
              stage: row.stage,
              createdAt: row.created_at,
              invitationAttempted: row.invite_attempted_at !== null,
              invitationRetryRequested:
                row.reason === "invitation_retry_requested" ||
                row.reason === "invitation_trace_requested" || invitationRepair !== null,
              inspectInvitationForm,
              ...(invitationInspectionGroupId && inspectionPlan ? {
                invitationInspectionGroupId,
                invitationInspectionRevision: inspectionPlan.revision,
              } : {}),
              ...(invitationRepair ? { invitationRepair } : {}),
              credential: openProvisioningCredential(row),
            },
          });
        }
        if ((data || []).length < 100) break;
      }
      return json({ job: null });
    }
    if (
      typeof body.userId !== "string" ||
      typeof body.leaseId !== "string" ||
      !/^[a-f0-9-]{36}$/.test(body.leaseId)
    )
      return json({ error: "Invalid job" }, 400);
    const { data: row, error } = await db
      .from("portal_displayr_provisioning")
      .select("*")
      .eq("user_id", body.userId)
      .eq("lease_id", body.leaseId)
      .gt("lease_until", new Date().toISOString())
      .maybeSingle();
    if (error) throw Error();
    if (!row) return json({ error: "Lease unavailable" }, 409);
    const args = { p_user_id: body.userId, p_lease_id: body.leaseId };
    const rpc = async (name: string, extra: Record<string, unknown> = {}) => {
      const result = await db.rpc(name, { ...args, ...extra });
      if (result.error) throw Error();
      if (result.data === true && name === "portal_displayr_advance_provisioning" &&
        extra.p_stage === "ready" && row.recovery_requested_at && row.recovery_invite_attempted_at) {
        console.info("[displayr-provisioning] recovered viewer access verified");
      }
      return json({ accepted: result.data === true });
    };
    if (body.operation === "release")
      return rpc("portal_displayr_release_provisioning");
    if (body.operation === "eligible")
      return json({ eligible: await provisioningEligible(body.userId) });
    if (!(await provisioningEligible(body.userId)))
      return json({ error: "Eligibility changed" }, 409);
    if (body.operation === "invitation_inspection") {
      const traced = row.stage === "invitation_pending" && row.reason === "invitation_trace_attempted";
      const deliveryCheck = shouldInspectInvitationDelivery(row) &&
        (await getDisplayrWorkspaceEnrollmentIds()).has(body.userId);
      if (!traced && !deliveryCheck) return json({ error: "Inspection unavailable" }, 409);
      const report = sanitizeInvitationInspection(body.report);
      if (!report) return json({ error: "Invalid inspection report" }, 400);
      const variant = body.variant;
      if (variant !== undefined && !["empty_group", "verified_group"].includes(variant)) {
        return json({ error: "Invalid inspection variant" }, 400);
      }
      if (deliveryCheck && variant !== "verified_group") {
        console.info("[displayr-provisioning] invitation delivery inspection", {
          mailbox: "no_candidate",
          directory: report.directoryStatus ?? "unknown",
        });
      }
      console.info("[displayr-provisioning] invitation form inspection " +
        JSON.stringify(variant ? { ...report, variant } : report));
      if (variant === "verified_group" && report.stage === "captured" &&
        report.directoryStatus === "absent" && report.ajaxReady === true && report.transport === "xhr" &&
        report.xhr === true && report.bodyParsed === true && report.companyMatches === true &&
        report.emailMatches === true && report.namePresent === true && report.userTypePresent === true &&
        report.duplicatesSafe === true && report.selectedGroupMatches === true && report.groupCount === 1 &&
        typeof body.groupId === "string" && typeof body.revision === "string" &&
        (deliveryCheck || invitationRepairWindowOpen(row))) {
        const plan = await getDisplayrPermissionPlan(body.userId);
        const approval = { revision: body.revision, groupId: body.groupId };
        if (matchesInvitationRepair(plan, approval)) {
          const now = Date.now();
          const timestamp = new Date(now).toISOString();
          const update = db.from("portal_displayr_provisioning")
            .update({
              reason: invitationRepairReason(deliveryCheck ? "requested" : "verified", approval),
              updated_at: timestamp,
              ...(deliveryCheck ? { recovery_requested_at: timestamp } : {}),
            })
            .eq("user_id", body.userId)
            .eq("lease_id", body.leaseId)
            .gt("lease_until", timestamp)
            .eq("stage", "invitation_pending")
            .eq("invite_attempted_at", row.invite_attempted_at)
            .is("activation_attempted_at", null)
            .is("displayr_user_id", null);
          const candidate = deliveryCheck
            ? update.is("reason", null).is("recovery_requested_at", null).is("recovery_invite_attempted_at", null)
              .gt("created_at", new Date(now - invitationRepairWindowMs).toISOString())
            : update.eq("reason", "invitation_trace_attempted").not("recovery_invite_attempted_at", "is", null)
              .gt("recovery_requested_at", new Date(now - invitationRepairWindowMs).toISOString());
          const result = await candidate.select("user_id").maybeSingle();
          if (result.error) throw Error();
          if (result.data) console.info(deliveryCheck
            ? "[displayr-provisioning] automatic verified-group invitation retry queued"
            : "[displayr-provisioning] repaired invitation ready for approval");
        }
      }
      return json({ accepted: true });
    }
    if (
      body.operation === "identity" &&
      (typeof body.displayrUserId !== "string" ||
        !/^[1-9][0-9]{0,15}$/.test(body.displayrUserId))
    )
      return json({ error: "Invalid identity" }, 400);
    if (body.operation === "identity")
      return rpc("portal_displayr_provisioning_identity", {
        p_displayr_user_id: body.displayrUserId,
      });
    if (body.operation === "permit" && body.kind === "invite_repair") {
      const repair = parseInvitationRepair(row.reason);
      if (repair?.stage !== "requested" ||
        body.groupId !== repair.groupId || body.revision !== repair.revision) return json({ accepted: false });
      const automatic = automaticInvitationRepairOpen(row) && (await getDisplayrWorkspaceEnrollmentIds()).has(body.userId);
      if (!automatic && !invitationRepairWindowOpen(row)) return json({ accepted: false });
      const plan = await getDisplayrPermissionPlan(body.userId);
      if (!matchesInvitationRepair(plan, repair)) return json({ accepted: false });
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const update = db.from("portal_displayr_provisioning")
        .update({
          reason: invitationRepairReason("attempted", repair),
          updated_at: nowIso,
          ...(automatic ? { recovery_invite_attempted_at: nowIso } : {}),
        })
        .eq("user_id", body.userId)
        .eq("lease_id", body.leaseId)
        .gt("lease_until", nowIso)
        .eq("stage", "invitation_pending")
        .eq("reason", row.reason)
        .eq("invite_attempted_at", row.invite_attempted_at)
        .gt("recovery_requested_at", new Date(now - invitationRepairWindowMs).toISOString())
        .eq("recovery_requested_at", row.recovery_requested_at)
        .is("activation_attempted_at", null)
        .is("displayr_user_id", null);
      const candidate = automatic
        ? update.is("recovery_invite_attempted_at", null)
        : update.not("recovery_invite_attempted_at", "is", null);
      const { data, error } = await candidate
        .select("lease_until,recovery_requested_at")
        .maybeSingle();
      if (error) throw Error();
      const decidedAt = Date.now();
      const accepted = Boolean(data && Date.parse(data.lease_until) > decidedAt &&
        Date.parse(data.recovery_requested_at) + invitationRepairWindowMs > decidedAt);
      if (accepted) console.info("[displayr-provisioning] repaired invitation authorized");
      return json({ accepted });
    }
    if (body.operation === "permit" && body.kind === "invite_retry") {
      if (row.reason !== "invitation_trace_requested") {
        return await rpc("portal_displayr_provisioning_permit_invite_retry");
      }
      const now = Date.now();
      const recoveryWindowMs = 24 * 60 * 60_000;
      const nowIso = new Date(now).toISOString();
      const { data, error } = await db
        .from("portal_displayr_provisioning")
        .update({
          reason: "invitation_trace_attempted",
          updated_at: nowIso,
        })
        .eq("user_id", body.userId)
        .eq("lease_id", body.leaseId)
        .gt("lease_until", nowIso)
        .eq("stage", "invitation_pending")
        .eq("reason", "invitation_trace_requested")
        .not("invite_attempted_at", "is", null)
        .gt("recovery_requested_at", new Date(now - recoveryWindowMs).toISOString())
        .not("recovery_invite_attempted_at", "is", null)
        .is("activation_attempted_at", null)
        .is("displayr_user_id", null)
        .select("lease_until,recovery_requested_at")
        .maybeSingle();
      if (error) throw Error();
      const decidedAt = Date.now();
      // A permit consumed at the deadline stays consumed even if forwarding is denied.
      return json({
        accepted: Boolean(
          data &&
          Date.parse(data.lease_until) > decidedAt &&
          Date.parse(data.recovery_requested_at) + recoveryWindowMs > decidedAt,
        ),
      });
    }
    if (body.operation === "permit")
      return rpc("portal_displayr_provisioning_permit", {
        p_operation: body.kind,
      });
    if (body.operation === "invitation") {
      if (row.stage !== "invitation_pending")
        return json({ error: "Invalid stage" }, 409);
      const repairAttempted = parseInvitationRepair(row.reason)?.stage === "attempted";
      let step = "connection";
      try {
        const mailbox = await getProvisioningMailboxReader();
        const since = new Date(row.created_at);
        step = "search";
        const found = await mailbox.findInvitationCandidates(body.userId, since);
        if (!found.complete || found.candidates.length > 1)
          return json({ status: "ambiguous" });
        if (!found.candidates.length) return json({ status: "none" });
        step = "verification";
        const link = await mailbox.readVerifiedInvitation(
          found.candidates[0].messageId,
          body.userId,
          since,
          process.env.DISPLAYR_SYNC_COMPANY_ID || "",
        );
        if (repairAttempted) {
          console.info("[displayr-provisioning] repaired invitation found in provisioning mailbox");
        }
        return json({ status: "verified", link });
      } catch (error) {
        if (repairAttempted) {
          const reason = error instanceof MailboxReadError || error instanceof InvitationVerificationError
            ? error.reason : "unavailable";
          const linkCheck = error instanceof InvitationVerificationError ? error.linkCheck : undefined;
          console.warn("[displayr-provisioning] repaired invitation mailbox check failed " + JSON.stringify({ step, reason, linkCheck }));
        }
        throw error;
      }
    }
    if (body.operation === "transition") {
      const reasons = new Set([
        "account_lookup_ambiguous",
        "existing_account_credentials",
        "invitation_not_verified",
        "activation_requires_review",
      ]);
      if (body.stage === "ready") {
        const plan = await getDisplayrPermissionPlan(body.userId),
          state = await getDisplayrPermissionState(body.userId);
        if (
          permissionStatus(plan, state).status !== "verified" ||
          state?.viewer_key !==
            createHash("sha256")
              .update(row.email.trim().toLowerCase())
              .digest("hex")
        )
          return json({ accepted: false });
      }
      return rpc("portal_displayr_advance_provisioning", {
        p_expected_stage: row.stage,
        p_stage: body.stage,
        p_reason:
          reasons.has(body.reason) ||
          (typeof body.reason === "string" &&
            /^account_lookup_ambiguous:(http|controls|location|row|shape_[0-9]{1,2}_[0-9]{1,2}_[0-9]{1,2}_[01])$/.test(
              body.reason,
            ))
            ? body.reason
            : null,
      });
    }
    return json({ error: "Invalid operation" }, 400);
  } catch {
    return json({ error: "Provisioning unavailable" }, 503);
  }
}
