import { NextRequest, NextResponse } from "next/server";
import { getPortalAccessContext } from "@/lib/portal/auth";
import { hasPortalWriteOrigin } from "@/lib/portal/host";
import { logPortalAdminAuditEvent } from "@/lib/portal/admin-audit";
import {
  getPortalCompanies,
  getPortalDashboardCatalog,
  getPortalDashboardConfig,
  getPortalDashboardConfigsByCompany,
  getPortalAnyActiveDashboardConfigBySlug,
} from "@/lib/portal/data";
import { getServiceSupabase } from "@/lib/supabase/server";

const NOINDEX_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
};

type DashboardConfigBody = {
  companyId?: string;
  dashboardSlug?: string;
  displayrEmbedUrl?: string;
  isActive?: boolean;
  isHidden?: boolean;
  notes?: string;
};

function asJson(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NOINDEX_HEADERS });
}

function normalizeUrl(rawUrl?: string | null) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";

  try {
    return new URL(trimmed).toString();
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  if (!hasPortalWriteOrigin(req)) {
    return asJson({ error: "Open Dashboard Access on an EcoFocus site and try assigning access again." }, 403);
  }
  const access = await getPortalAccessContext();
  if (!access || access.user.role !== "support_admin") {
    return asJson({ error: "Unauthorized" }, 401);
  }
  if (access.isPreviewMode) {
    return asJson({ error: "Support preview mode is read-only. Exit preview mode to change dashboard access." }, 403);
  }

  let body: DashboardConfigBody;
  try {
    body = (await req.json()) as DashboardConfigBody;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
  } catch {
    return asJson({ error: "Invalid body" }, 400);
  }

  const companyId = String(body.companyId || "").trim();
  const dashboardSlug = String(body.dashboardSlug || "").trim();
  const isActive = Boolean(body.isActive);
  const isHidden = Boolean(body.isHidden);
  const normalizedUrl = normalizeUrl(body.displayrEmbedUrl);
  const notes = String(body.notes || "").trim() || null;

  if (!companyId || !dashboardSlug) {
    return asJson({ error: "companyId and dashboardSlug are required." }, 400);
  }

  if (normalizedUrl === null) {
    return asJson({ error: "Please enter a valid dashboard URL." }, 400);
  }

  const companies = await getPortalCompanies();
  if (!companies.find((company) => company.id === companyId)) {
    return asJson({ error: "Company not found." }, 404);
  }

  const dashboard = (await getPortalDashboardCatalog()).find((item) => item.slug === dashboardSlug);
  if (!dashboard) {
    return asJson({ error: "Dashboard not found." }, 404);
  }

  const existingConfig =
    (await getPortalDashboardConfigsByCompany(companyId)).find((config) => config.dashboardSlug === dashboardSlug) || null;
  const fallbackConfig =
    !normalizedUrl && !existingConfig && dashboard.availableToAll
      ? await getPortalAnyActiveDashboardConfigBySlug(dashboardSlug)
      : null;
  const persistedUrl = normalizedUrl || existingConfig?.displayrEmbedUrl || fallbackConfig?.displayrEmbedUrl || "";

  if (isActive && !persistedUrl && !isHidden) {
    return asJson({ error: "An active dashboard needs a private dashboard URL." }, 400);
  }

  if (!isActive && !existingConfig && !persistedUrl) {
    return asJson({ ok: true, skipped: true });
  }

  try {
    const admin = getServiceSupabase();
    const { error } = await admin.rpc("portal_save_dashboard_assignment", {
      p_company_id: companyId, p_dashboard_slug: dashboardSlug,
      p_url: persistedUrl, p_active: isActive, p_hidden: isHidden,
      p_notes: notes, p_actor: access.user.id,
    });

    if (error) {
      return asJson({ error: error.message }, 500);
    }

    await logPortalAdminAuditEvent({
      access,
      action: "dashboard_access_updated",
      title: dashboard.name,
      companyId,
      entityId: `${companyId}:${dashboardSlug}`,
      notes: isActive
        ? `Dashboard access enabled${persistedUrl ? " with a configured URL" : ""}.`
        : "Dashboard access disabled for this workspace.",
      metadata: {
        dashboardSlug,
        isActive,
        isHidden,
        hasUrl: Boolean(persistedUrl),
        hasNotes: Boolean(notes),
      },
    });

    return asJson({ ok: true });
  } catch (error) {
    return asJson(
      {
        error: error instanceof Error ? error.message : "Dashboard config storage unavailable.",
      },
      503,
    );
  }
}

export async function GET(req: NextRequest) {
  const access = await getPortalAccessContext();
  if (!access || access.user.role !== "support_admin") {
    return asJson({ error: "Unauthorized" }, 401);
  }

  const companyId = String(req.nextUrl.searchParams.get("companyId") || "").trim();
  const dashboardSlug = String(req.nextUrl.searchParams.get("dashboardSlug") || "").trim();

  if (!companyId || !dashboardSlug) {
    return asJson({ error: "companyId and dashboardSlug are required." }, 400);
  }

  const dashboard = (await getPortalDashboardCatalog()).find((item) => item.slug === dashboardSlug);
  if (!dashboard) {
    return asJson({ error: "Dashboard not found." }, 404);
  }

  const config = await getPortalDashboardConfig(companyId, dashboardSlug);
  const fallbackConfig =
    !config && dashboard.availableToAll ? await getPortalAnyActiveDashboardConfigBySlug(dashboardSlug) : null;
  return asJson({
    ok: true,
    config: config
      ? {
          companyId: config.companyId,
          dashboardSlug: config.dashboardSlug,
          displayrEmbedUrl: config.displayrEmbedUrl,
          isActive: config.isActive,
          isHidden: config.isHidden ?? false,
          notes: config.notes || "",
          isFallback: false,
        }
      : fallbackConfig
        ? {
            companyId,
            dashboardSlug,
            displayrEmbedUrl: fallbackConfig.displayrEmbedUrl,
            isActive: false,
            isHidden: false,
            notes: "",
            isFallback: true,
          }
        : null,
  });
}
