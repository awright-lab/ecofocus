import { NextRequest, NextResponse } from "next/server";
import {
  PORTAL_PREVIEW_ROLE_COOKIE,
  PORTAL_WORKSPACE_COOKIE,
  getAllowedPreviewRolesForWorkspace,
  getPortalAccessContext,
} from "@/lib/portal/auth";
import { getPortalSubscriptionByCompany } from "@/lib/portal/data";
import type { PortalPreviewRole } from "@/lib/portal/types";

const NOINDEX_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
};

function asJson(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NOINDEX_HEADERS });
}

export async function POST(req: NextRequest) {
  const access = await getPortalAccessContext();
  if (!access || access.user.role !== "support_admin") {
    return asJson({ error: "Unauthorized" }, 401);
  }

  let body: { role?: PortalPreviewRole | "off"; companyId?: string };
  try {
    body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return asJson({ error: "Invalid body" }, 400);
    }
  } catch {
    return asJson({ error: "Invalid body" }, 400);
  }

  const role = String(body.role || "").trim();
  const response = asJson({ ok: true, role });

  if (!role || role === "off") {
    response.cookies.set({
      name: PORTAL_PREVIEW_ROLE_COOKIE,
      value: "",
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: process.env.NODE_ENV === "production",
      maxAge: 0,
    });
    response.cookies.set({
      name: PORTAL_WORKSPACE_COOKIE,
      value: access.homeCompany.id,
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: process.env.NODE_ENV === "production",
      maxAge: 60 * 60 * 24 * 30,
    });
    return response;
  }

  const company = body.companyId === undefined
    ? access.company
    : access.accessibleCompanies.find((item) => item.id === body.companyId);
  if (!company) {
    return asJson({ error: "Workspace not available for this user." }, 403);
  }

  const allowedRole = getAllowedPreviewRolesForWorkspace(access.user.role, company.subscriberType)
    .find((item) => item === role);
  if (!allowedRole) {
    return asJson({ error: "Preview role not available for this workspace." }, 403);
  }

  if (body.companyId !== undefined) {
    if (!(await getPortalSubscriptionByCompany(company.id))) {
      return asJson({ error: "This workspace needs a subscription before it can be previewed." }, 409);
    }
    response.cookies.set({
      name: PORTAL_WORKSPACE_COOKIE,
      value: company.id,
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: process.env.NODE_ENV === "production",
      maxAge: 60 * 60 * 24 * 30,
    });
  }

  response.cookies.set({
    name: PORTAL_PREVIEW_ROLE_COOKIE,
    value: allowedRole,
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 8,
  });

  return response;
}
