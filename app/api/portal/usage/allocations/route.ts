import { NextRequest, NextResponse } from "next/server";
import { getPortalAccessContext } from "@/lib/portal/auth";
import { getPortalTeamMembersByCompany } from "@/lib/portal/data";
import { canManageTeamHours } from "@/lib/portal/team-hour-activity";
import { isUsagePool, requiresDemoAllocation } from "@/lib/portal/usage-pool";
import { getServiceSupabase } from "@/lib/supabase/server";

const NOINDEX_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
};

type AllocationBody = {
  userId?: string;
  allocatedHours?: number;
  usagePool?: unknown;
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
    return asJson({ error: "Preview mode is read-only. Exit preview mode to update allocations." }, 403);
  }
  if (
    access.effectiveRole !== "client_admin" &&
    access.effectiveRole !== "agency_admin" &&
    access.effectiveRole !== "support_admin"
  ) {
    return asJson({ error: "Only admins can update usage allocations." }, 403);
  }

  let body: AllocationBody;
  try {
    body = (await req.json()) as AllocationBody;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return asJson({ error: "Invalid body" }, 400);
    }
  } catch {
    return asJson({ error: "Invalid body" }, 400);
  }

  const userId = String(body.userId || "").trim();
  const allocatedHours = Number(body.allocatedHours);
  const usagePool = body.usagePool === undefined ? "licensed" : body.usagePool;
  if (!isUsagePool(usagePool)) {
    return asJson({ error: "Choose Licensed or Demo hours." }, 400);
  }
  if (!userId || !Number.isFinite(allocatedHours) || allocatedHours < 0) {
    return asJson({ error: "userId and a non-negative allocatedHours value are required." }, 400);
  }
  if (usagePool === "demo" && (!Number.isInteger(body.allocatedHours) || allocatedHours > 2_147_483_647)) {
    return asJson({ error: "Enter a whole number of Demo hours." }, 400);
  }
  if (usagePool === "demo" && !await canManageTeamHours(access.user, access.company.id)) {
    return asJson({ error: "Only workspace admins can assign Demo hours." }, 403);
  }
  if (usagePool === "licensed" && access.subscription.planName === "Demo Suite") {
    return asJson({ error: "Demo Suite workspaces assign hours from the Demo allowance." }, 400);
  }

  const teamMembers = await getPortalTeamMembersByCompany(access.company.id);
  const targetMember = teamMembers.find((member) => member.id === userId);
  if (!targetMember && (usagePool === "demo" || access.effectiveRole !== "support_admin")) {
    return asJson({ error: "Team member not found for this workspace." }, 404);
  }

  const companyId =
    access.effectiveRole === "support_admin"
      ? String(targetMember?.companyId || access.company.id)
      : access.company.id;

  try {
    const admin = getServiceSupabase();
    if (usagePool === "demo") {
      if (!targetMember || !requiresDemoAllocation(targetMember.role)) {
        return asJson({ error: "This teammate does not use an individual Demo allocation." }, 400);
      }
      const { data, error } = await admin.rpc("portal_set_demo_usage_allocation", {
        p_company_id: access.company.id,
        p_user_id: userId,
        p_allocated_hours: allocatedHours,
      });
      if (error) {
        console.warn("[portal/usage/allocations] Demo allocation failed.", { error: error.message });
        return asJson({ error: "Demo hours couldn’t be saved. Try again." }, 503);
      }
      if (data !== true) {
        return asJson({ error: "This assignment exceeds the company’s Demo allowance. Check the hours left to assign." }, 409);
      }
      return asJson({ ok: true });
    }

    const { error } = await admin.from("portal_usage_allocations").upsert({
      company_id: companyId,
      user_id: userId,
      allocated_hours: allocatedHours,
      updated_at: new Date().toISOString(),
    });

    if (error) {
      return asJson({ error: error.message }, 500);
    }

    return asJson({ ok: true });
  } catch (error) {
    return asJson(
      {
        error: error instanceof Error ? error.message : "Allocation storage unavailable.",
      },
      503,
    );
  }
}
