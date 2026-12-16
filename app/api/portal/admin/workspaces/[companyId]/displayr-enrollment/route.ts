import { NextRequest, NextResponse } from "next/server";
import { logPortalAdminAuditEvent } from "@/lib/portal/admin-audit";
import { getPortalAccessContext } from "@/lib/portal/auth";
import { hasPortalWriteOrigin } from "@/lib/portal/host";
import { getServiceSupabase } from "@/lib/supabase/server";

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
    },
  });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ companyId: string }> }) {
  if (!hasPortalWriteOrigin(req)) {
    return json({ error: "Open Manage Workspaces on an EcoFocus site to change Displayr approval." }, 403);
  }
  const access = await getPortalAccessContext();
  if (!access?.session || access.user.role !== "support_admin") {
    return json({ error: "Administrator session required." }, 403);
  }
  if (access.isPreviewMode) {
    return json({ error: "Exit support preview mode to change Displayr approval." }, 403);
  }

  const { companyId } = await params;
  const targetCompanyId = companyId.trim();
  if (!targetCompanyId) return json({ error: "Workspace id is required." }, 400);

  const body = await req.json().catch(() => null);
  if (typeof body?.enabled !== "boolean") {
    return json({ error: "An enabled status is required." }, 400);
  }
  const { enabled } = body;
  const storageError = { error: "Displayr workspace approval could not be saved." };

  try {
    const admin = getServiceSupabase();
    const { data: company, error: companyError } = await admin
      .from("portal_companies")
      .select("id, name, subscriber_type")
      .eq("id", targetCompanyId)
      .maybeSingle();
    if (companyError) return json(storageError, 503);
    if (!company) return json({ error: "Workspace not found." }, 404);
    if (company.subscriber_type !== "brand" && company.subscriber_type !== "agency") {
      return json({ error: "Displayr approval is available for Brand and Agency workspaces." }, 400);
    }

    const enrollments = admin.from("portal_displayr_workspace_enrollments");
    const { data: changed, error: writeError } = enabled
      ? await enrollments
          .upsert(
            { company_id: company.id, enabled_by_user_id: access.user.id },
            { onConflict: "company_id", ignoreDuplicates: true },
          )
          .select("company_id")
      : await enrollments.delete().eq("company_id", company.id).select("company_id");
    if (writeError) return json(storageError, 503);

    if (changed?.length) {
      await logPortalAdminAuditEvent({
        access,
        action: "displayr_workspace_enrollment_changed",
        title: String(company.name),
        companyId: company.id,
        entityId: `displayr-workspace-enrollment:${company.id}`,
        notes: enabled ? "Approved the workspace for automated Displayr setup." : "Removed automated Displayr setup approval.",
        metadata: { enabled },
      });
    }

    return json({ enabled });
  } catch {
    return json(storageError, 503);
  }
}
