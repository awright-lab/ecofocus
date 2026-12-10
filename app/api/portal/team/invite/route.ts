import { NextRequest, NextResponse } from "next/server";
import { getPortalAccessContext } from "@/lib/portal/auth";
import { getPortalCompanies, getPortalSubscriptionByCompany, isPortalWorkspaceManager } from "@/lib/portal/data";
import { sendPortalTeamInviteEmail } from "@/lib/portal/email";
import { getPortalOrigin } from "@/lib/portal/host";
import { createPortalPasswordSetupToken, createPortalTeamInvite } from "@/lib/portal/provisioning";
import { getServiceSupabase } from "@/lib/supabase/server";

const NOINDEX_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
};

type InviteBody = {
  companyId?: string;
  name?: string;
  email?: string;
  role?: "client_user" | "client_admin" | "agency_user" | "agency_admin";
};

function asJson(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NOINDEX_HEADERS });
}

export async function POST(req: NextRequest) {
  const access = await getPortalAccessContext();
  if (!access || !isPortalWorkspaceManager(access.user.role)) {
    return asJson({ error: "Unauthorized" }, 401);
  }
  if (access.isPreviewMode) {
    return asJson({ error: "Support preview mode is read-only. Exit preview mode to invite teammates." }, 403);
  }

  let body: InviteBody;
  try {
    body = (await req.json()) as InviteBody;
  } catch {
    return asJson({ error: "Invalid body" }, 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return asJson({ error: "Invalid body" }, 400);
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (!name || !email) {
    return asJson({ error: "Name and email are required." }, 400);
  }
  const companyId = body.companyId;
  const adminAssignment = companyId !== undefined;
  if (adminAssignment && access.user.role !== "support_admin") {
    return asJson({ error: "Only EcoFocus support admins can assign users to another workspace." }, 403);
  }

  const company = adminAssignment
    ? (await getPortalCompanies()).find((item) =>
        item.id === companyId && item.id !== access.homeCompany.id && item.subscriberType !== "internal")
    : access.company;
  if (!company) return asJson({ error: "Client workspace not found." }, 404);

  const subscription = adminAssignment ? await getPortalSubscriptionByCompany(company.id) : access.subscription;
  if (!subscription) return asJson({ error: "Set up the workspace subscription before assigning users." }, 400);

  const companyType = company.subscriberType || "brand";
  const role =
    companyType === "agency"
      ? body.role === "agency_admin"
        ? "agency_admin"
        : "agency_user"
      : body.role === "client_admin"
        ? "client_admin"
        : "client_user";

  try {
    const result = await createPortalTeamInvite({
      companyId: company.id,
      subscriptionId: subscription.id,
      adminAssignment,
      name,
      email,
      role,
    });

    if (adminAssignment && result.alreadyActive) {
      return asJson({ ok: true, assigned: true, email: result.email });
    }

    const inviteUrl = new URL("/set-password", getPortalOrigin(req.url));
    inviteUrl.searchParams.set("email", result.email);
    inviteUrl.searchParams.set("invite", "1");
    const setupToken = await createPortalPasswordSetupToken({
      createdByUserId: access.user.id,
      email: result.email,
      userId: result.userId,
    });
    inviteUrl.searchParams.set("setup", setupToken.token);
    inviteUrl.searchParams.set("token", setupToken.token);
    const emailDelivery = await sendPortalTeamInviteEmail({
      companyName: company.name,
      inviteUrl: inviteUrl.toString(),
      invitedByName: access.user.name,
      recipientName: name,
      roleLabel: role.replace("_", " "),
      to: result.email,
    });
    const emailSent = emailDelivery.emailSent;
    const emailWarning = emailDelivery.emailWarning;
    const deliveryStatus = emailSent ? "sent" : "manual_only";
    const now = new Date().toISOString();

    try {
      const admin = getServiceSupabase();
      await admin.from("portal_team_invites").insert({
        company_id: company.id,
        invited_user_id: result.userId,
        invited_name: name,
        invited_email: result.email,
        invited_role: role,
        invited_by_user_id: access.user.id,
        invite_url: inviteUrl.toString(),
        delivery_status: deliveryStatus,
        delivery_message: emailWarning,
        created_at: now,
        updated_at: now,
        last_sent_at: emailSent ? now : null,
      });
    } catch (error) {
      console.warn("[portal/team/invite] Unable to store invite activity.", {
        email: result.email,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return asJson(
      {
        ok: true,
        invitedUserId: result.userId,
        email: result.email,
        inviteUrl: inviteUrl.toString(),
        emailSent,
        emailWarning,
      },
      201,
    );
  } catch (error) {
    return asJson(
      {
        error: error instanceof Error ? error.message : "Unable to create the team invite.",
      },
      400,
    );
  }
}
