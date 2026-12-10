import { NextRequest, NextResponse } from "next/server";
import { getPortalAccessContext } from "@/lib/portal/auth";
import { logPortalAdminAuditEvent } from "@/lib/portal/admin-audit";
import { hasPortalWriteOrigin } from "@/lib/portal/host";
import { getPortalDashboardCatalog } from "@/lib/portal/data";
import { getServiceSupabase } from "@/lib/supabase/server";

const NOINDEX_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
};

type DashboardCatalogBody = {
  slug?: string;
  name?: string;
  description?: string;
  accessTag?: string;
  embedAccess?: "public_link" | "displayr_login_required";
  availableToAll?: boolean;
};

function asJson(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NOINDEX_HEADERS });
}

function normalizeCatalogStorageError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("portal_dashboards") || message.includes("available_to_all")) {
    return "Dashboard catalog storage is not ready yet. Apply docs/portal_dashboards.sql in Supabase first.";
  }
  return message;
}

function dashboardSlugFromName(name: string) {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 80)
    .replace(/-+$/, "") || "dashboard";
}

async function requireSupportAdmin() {
  const access = await getPortalAccessContext();
  if (!access || access.user.role !== "support_admin") {
    return { error: asJson({ error: "Unauthorized" }, 401) };
  }
  if (access.isPreviewMode) {
    return {
      error: asJson(
        { error: "Support preview mode is read-only. Exit preview mode to change the dashboard catalog." },
        403,
      ),
    };
  }

  return { access };
}

async function saveCatalogEntry(req: NextRequest, editing: boolean) {
  if (!hasPortalWriteOrigin(req)) {
    return asJson({ error: "Open Dashboard Access on an EcoFocus site and try saving again." }, 403);
  }

  const auth = await requireSupportAdmin();
  if (auth.error) return auth.error;

  let body: DashboardCatalogBody;
  try {
    body = (await req.json()) as DashboardCatalogBody;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
  } catch {
    return asJson({ error: "Invalid body" }, 400);
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const accessTag = typeof body.accessTag === "string" ? body.accessTag.trim() : "";
  const embedAccess =
    body.embedAccess === "displayr_login_required" ? "displayr_login_required" : "public_link";
  const availableToAll = Boolean(body.availableToAll);
  const existingSlug = typeof body.slug === "string" ? body.slug.trim() : "";

  if (!name || !description || !accessTag) {
    return asJson({ error: "Name, description, and category are required." }, 400);
  }
  if (editing && !existingSlug) {
    return asJson({ error: "An existing dashboard is required." }, 400);
  }
  if (!editing && existingSlug) {
    return asJson({ error: "Refresh the page to use the automatic dashboard URL." }, 400);
  }

  try {
    const admin = getServiceSupabase();
    const values = {
      name,
      description,
      access_tag: accessTag,
      embed_access: embedAccess,
      available_to_all: availableToAll,
      updated_at: new Date().toISOString(),
    };
    let slug = existingSlug;
    if (editing) {
      const { data, error } = await admin.from("portal_dashboards")
        .update(values).eq("slug", slug).select("slug").maybeSingle();
      if (error) return asJson({ error: normalizeCatalogStorageError(error.message) }, 500);
      if (!data) return asJson({ error: "Dashboard not found." }, 404);
    } else {
      const base = dashboardSlugFromName(name);
      // Reserve the URL by inserting against the unique constraints so two
      // simultaneous saves cannot overwrite one another.
      for (let attempt = 1; attempt <= 20; attempt += 1) {
        const suffix = attempt === 1 ? "" : `-${attempt}`;
        const candidate = base.slice(0, 80 - suffix.length).replace(/-+$/, "") + suffix;
        const { error } = await admin.from("portal_dashboards").insert({
          ...values,
          id: `dashboard-${candidate}`,
          slug: candidate,
        });
        if (!error) {
          slug = candidate;
          break;
        }
        if (error.code !== "23505") {
          return asJson({ error: normalizeCatalogStorageError(error.message) }, 500);
        }
      }
      if (!slug) {
        return asJson({ error: "Too many dashboards use this name. Try a more specific name." }, 409);
      }
    }

    await logPortalAdminAuditEvent({
      access: auth.access,
      action: editing ? "dashboard_catalog_updated" : "dashboard_catalog_created",
      title: name,
      entityId: slug,
      notes: editing
        ? `Dashboard catalog details updated for ${slug}.`
        : `Dashboard added to the shared catalog as ${slug}.`,
      metadata: { slug, accessTag, availableToAll, embedAccess },
    });

    return asJson({ ok: true, slug }, editing ? 200 : 201);
  } catch (error) {
    return asJson({ error: normalizeCatalogStorageError(error) }, 503);
  }
}

export async function POST(req: NextRequest) {
  return saveCatalogEntry(req, false);
}

export async function PATCH(req: NextRequest) {
  return saveCatalogEntry(req, true);
}

export async function DELETE(req: NextRequest) {
  if (!hasPortalWriteOrigin(req)) {
    return asJson({ error: "Open Dashboard Access on an EcoFocus site and try again." }, 403);
  }
  const auth = await requireSupportAdmin();
  if (auth.error) return auth.error;

  const slug = String(req.nextUrl.searchParams.get("slug") || "").trim();
  if (!slug) {
    return asJson({ error: "slug is required." }, 400);
  }

  try {
    const admin = getServiceSupabase();
    const dashboard = (await getPortalDashboardCatalog()).find((item) => item.slug === slug) || null;
    const { error: deleteConfigsError } = await admin
      .from("portal_dashboard_configs")
      .delete()
      .eq("dashboard_slug", slug);

    if (deleteConfigsError) {
      return asJson({ error: normalizeCatalogStorageError(deleteConfigsError.message) }, 500);
    }

    const { error } = await admin.from("portal_dashboards").delete().eq("slug", slug);
    if (error) {
      return asJson({ error: normalizeCatalogStorageError(error.message) }, 500);
    }

    await logPortalAdminAuditEvent({
      access: auth.access,
      action: "dashboard_catalog_deleted",
      title: dashboard?.name || slug,
      entityId: slug,
      notes: "Dashboard removed from the shared catalog and workspace access mappings were deleted.",
      metadata: {
        slug,
      },
    });

    return asJson({ ok: true });
  } catch (error) {
    return asJson(
      {
        error: normalizeCatalogStorageError(error),
      },
      503,
    );
  }
}
