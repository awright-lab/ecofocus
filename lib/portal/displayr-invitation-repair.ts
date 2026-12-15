import type { permissionPlan } from "./displayr-permissions";

type Plan = ReturnType<typeof permissionPlan>;
type RepairStage = "verified" | "requested" | "attempted";

type InvitationRepair = {
  stage: RepairStage;
  revision: string;
  groupId: string;
};

export function parseInvitationRepair(reason?: string | null): InvitationRepair | null {
  const match = /^invitation_repair_(verified|requested|attempted):([a-f0-9]{64}):([1-9][0-9]{0,15})$/.exec(reason ?? "");
  return match ? { stage: match[1] as RepairStage, revision: match[2], groupId: match[3] } : null;
}

export function invitationRepairReason(stage: RepairStage, plan: Pick<InvitationRepair, "revision" | "groupId">) {
  return `invitation_repair_${stage}:${plan.revision}:${plan.groupId}`;
}

export function matchesInvitationRepair(plan: Plan, repair: Pick<InvitationRepair, "revision" | "groupId">) {
  return !plan.blocked && plan.revision === repair.revision &&
    plan.groupIds.length === 1 && plan.groupIds[0] === repair.groupId;
}

export const invitationRepairWindowMs = 24 * 60 * 60_000;

export function invitationRepairWindowOpen(row: {
  stage: string;
  invite_attempted_at: string | null;
  recovery_requested_at: string | null;
  recovery_invite_attempted_at: string | null;
  activation_attempted_at: string | null;
  displayr_user_id: string | null;
}, now = Date.now()) {
  return row.stage === "invitation_pending" && !!row.invite_attempted_at &&
    !!row.recovery_requested_at && Date.parse(row.recovery_requested_at) + invitationRepairWindowMs > now &&
    !!row.recovery_invite_attempted_at && row.activation_attempted_at === null && row.displayr_user_id === null;
}
