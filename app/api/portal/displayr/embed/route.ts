import { NextRequest, NextResponse } from "next/server";
import { getPortalAccessContext } from "@/lib/portal/auth";
import {
  logDisplayrEmbedRedirectEvent,
  resolveDisplayrEmbedUrl,
  verifyDisplayrEmbedToken,
} from "@/lib/portal/displayr";
import { getPortalDashboardForUser, getPortalUsageStatus } from "@/lib/portal/data";
import { registerDashboardUsageSession } from "@/lib/portal/dashboard-usage-session";
import { getDashboardUsagePool } from "@/lib/portal/usage-pool";
import { getSession } from "@/lib/supabase/server";
import { getDisplayrEnrollment, hasDisplayrManagedHistory } from "@/lib/portal/displayr-enrollment";
import { launchDisplayrGateway } from "@/lib/portal/displayr-gateway";
import { displayrGatewayFailureCode } from "@/lib/portal/displayr-gateway-diagnostics";

const NOINDEX_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
  "Cache-Control": "no-store, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
};

export async function GET(req: NextRequest) {
  const access = await getPortalAccessContext();
  if (!access) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NOINDEX_HEADERS });
  }

  const token = req.nextUrl.searchParams.get("token") || "";
  const payload = verifyDisplayrEmbedToken(token);
  if (!payload) {
    return NextResponse.json({ error: "Invalid or expired embed token." }, { status: 400, headers: NOINDEX_HEADERS });
  }

  if (payload.viewerCompanyId !== access.company.id || payload.userId !== access.user.id) {
    return NextResponse.json({ error: "Embed token does not match this portal session." }, { status: 403, headers: NOINDEX_HEADERS });
  }

  const dashboard = await getPortalDashboardForUser(access.effectiveUser, payload.dashboardSlug, access.company.id);
  if (!dashboard || (payload.targetCompanyId !== access.company.id && access.effectiveRole !== "support_admin")) {
    return NextResponse.json({ error: "Dashboard access denied." }, { status: 403, headers: NOINDEX_HEADERS });
  }

  let viewerUsesGateway: boolean;
  try {
    viewerUsesGateway = (await getDisplayrEnrollment(access.user.id)).gateway;
    if (!viewerUsesGateway && await hasDisplayrManagedHistory(access.user.id)) {
      return NextResponse.json({ error: "Displayr viewer enrollment is required." }, { status: 403, headers: NOINDEX_HEADERS });
    }
  } catch {
    return NextResponse.json({ error: "Displayr enrollment is unavailable." }, { status: 503, headers: NOINDEX_HEADERS });
  }

  if (!access.isPreviewMode && access.effectiveRole !== "support_admin") {
    const pool = getDashboardUsagePool(dashboard.accessTag);
    const billingCompanyId = pool === "demo" ? access.company.id : access.billingCompany.id;
    const usage = await getPortalUsageStatus(access.effectiveUser, pool, {
      billingCompanyId,
      demoSuite: access.subscription.planName === "Demo Suite",
    });
    if (usage.isLocked || (pool === "demo" && !payload.usageSessionId)) {
      return NextResponse.json({ error: "Dashboard hour allowance unavailable." }, { status: 403, headers: NOINDEX_HEADERS });
    }
    if (payload.usageSessionId && access.session) {
      try {
        const sessionPool = await registerDashboardUsageSession({
          workspaceCompanyId: access.company.id,
          userId: access.user.id,
          dashboardId: dashboard.id,
          sessionId: payload.usageSessionId,
        }, billingCompanyId, pool);
        if (sessionPool !== pool) {
          return NextResponse.json({ error: "Reopen the dashboard to start a new session." }, { status: 409, headers: NOINDEX_HEADERS });
        }
      } catch {
        return NextResponse.json({ error: "Dashboard hours could not be verified." }, { status: 503, headers: NOINDEX_HEADERS });
      }
    }
  }

  if (viewerUsesGateway) {
    if (!access.session || access.isPreviewMode || payload.targetCompanyId !== access.company.id) {
      return NextResponse.json({ error: "Pilot requires your own authenticated workspace session." }, { status: 403, headers: NOINDEX_HEADERS });
    }
    try {
      const session = await getSession();
      if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NOINDEX_HEADERS });
      const launch = await launchDisplayrGateway({ accessToken: session.access_token, companyId: access.company.id, dashboardSlug: payload.dashboardSlug }, access.user.id);
      return NextResponse.redirect(launch, { status: 303, headers: NOINDEX_HEADERS });
    } catch (error) {
      const code = displayrGatewayFailureCode(error);
      console.error('[displayr-gateway] launch failed', { code });
      return NextResponse.json({ error: "Dashboard access is temporarily unavailable. Select Reconnect dashboard to retry.", code }, { status: 503, headers: NOINDEX_HEADERS });
    }
  }

  const displayrUrl = await resolveDisplayrEmbedUrl(payload.targetCompanyId, payload.dashboardSlug);
  if (!displayrUrl) {
    return NextResponse.json({ error: "Dashboard mapping not available." }, { status: 404, headers: NOINDEX_HEADERS });
  }

  await logDisplayrEmbedRedirectEvent({
    userId: access.user.id,
    companyId: access.company.id,
    targetCompanyId: payload.targetCompanyId,
    dashboardId: dashboard.id,
    dashboardName: dashboard.name,
    dashboardSlug: dashboard.slug,
    userAgent: req.headers.get("user-agent"),
  });

  return NextResponse.redirect(displayrUrl, {
    status: 307,
    headers: NOINDEX_HEADERS,
  });
}
