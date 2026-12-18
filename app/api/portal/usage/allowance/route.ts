import { NextRequest, NextResponse } from "next/server";
import { getPortalAccessContext } from "@/lib/portal/auth";
import { logPortalAdminAuditEvent } from "@/lib/portal/admin-audit";
import { getPortalCompanies } from "@/lib/portal/data";
import { isUsagePool, usageAllowanceTable } from "@/lib/portal/usage-pool";
import { getServiceSupabase } from "@/lib/supabase/server";

const NOINDEX_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
};

type AllowanceBody = {
  companyId?: string;
  annualHoursLimit?: number;
  hoursUsed?: number;
  periodStart?: string;
  periodEnd?: string;
  usagePool?: unknown;
};

function asJson(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NOINDEX_HEADERS });
}

export async function POST(req: NextRequest) {
  const access = await getPortalAccessContext();
  if (!access || access.user.role !== "support_admin") {
    return asJson({ error: "Unauthorized" }, 401);
  }
  if (access.isPreviewMode) {
    return asJson({ error: "Support preview mode is read-only. Exit preview mode to change allowance data." }, 403);
  }

  let body: AllowanceBody;
  try {
    body = (await req.json()) as AllowanceBody;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return asJson({ error: "Invalid body" }, 400);
    }
  } catch {
    return asJson({ error: "Invalid body" }, 400);
  }

  const companyId = String(body.companyId || "").trim();
  const annualHoursLimit = Number(body.annualHoursLimit);
  const hoursUsed = Number(body.hoursUsed);
  const periodStart = String(body.periodStart || "").trim();
  const periodEnd = String(body.periodEnd || "").trim();
  const hasPeriodStart = Boolean(periodStart);
  const hasPeriodEnd = Boolean(periodEnd);
  const usagePool = body.usagePool === undefined ? "licensed" : body.usagePool;

  if (!isUsagePool(usagePool)) {
    return asJson({ error: "Invalid usage pool." }, 400);
  }

  if (!companyId || !Number.isSafeInteger(annualHoursLimit) || annualHoursLimit < 0 ||
      !Number.isSafeInteger(hoursUsed) || hoursUsed < 0) {
    return asJson({ error: "Provide a company and non-negative whole numbers for the allowance and starting hours used." }, 400);
  }

  if (hasPeriodStart !== hasPeriodEnd) {
    return asJson({ error: "Provide both periodStart and periodEnd, or leave both blank." }, 400);
  }
  if (hasPeriodStart && (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd) || periodStart > periodEnd)) {
    return asJson({ error: "Provide a valid start and end date in chronological order." }, 400);
  }

  const companies = await getPortalCompanies();
  const company = companies.find((company) => company.id === companyId);
  if (!company) {
    return asJson({ error: "Company not found." }, 404);
  }

  try {
    const admin = getServiceSupabase();
    const { error } = await admin.from(usageAllowanceTable(usagePool)).upsert({
      company_id: companyId,
      annual_hours_limit: annualHoursLimit,
      hours_used: hoursUsed,
      period_start: hasPeriodStart ? periodStart : null,
      period_end: hasPeriodEnd ? periodEnd : null,
      updated_at: new Date().toISOString(),
    });

    if (error) {
      if (usagePool === "demo" && error.code === "23514") {
        return asJson({ error: "Reduce teammate demo allocations before lowering this allowance below the hours already assigned." }, 409);
      }
      return asJson({ error: error.message }, 500);
    }

    const poolLabel = usagePool === "demo" ? "Demo" : "Licensed";
    await logPortalAdminAuditEvent({
      access,
      action: "usage_allowance_updated",
      title: company.name,
      companyId,
      entityId: usagePool === "demo" ? `allowance:${companyId}:demo` : `allowance:${companyId}`,
      notes: `${poolLabel} allowance updated to ${annualHoursLimit} hours with ${hoursUsed} starting hours used.`,
      metadata: {
        usagePool,
        annualHoursLimit,
        hoursUsed,
        periodStart: hasPeriodStart ? periodStart : null,
        periodEnd: hasPeriodEnd ? periodEnd : null,
      },
    });

    return asJson({ ok: true });
  } catch (error) {
    return asJson(
      {
        error: error instanceof Error ? error.message : "Allowance storage unavailable.",
      },
      503,
    );
  }
}
