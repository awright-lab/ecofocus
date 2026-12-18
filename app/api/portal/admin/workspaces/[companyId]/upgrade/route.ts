import { NextRequest, NextResponse } from "next/server";
import { logPortalAdminAuditEvent } from "@/lib/portal/admin-audit";
import { getPortalAccessContext } from "@/lib/portal/auth";
import { ensurePortalStripeCustomer } from "@/lib/portal/billing";
import { getServiceSupabase } from "@/lib/supabase/server";

const ENTERPRISE_PLAN_NAME = "Enterprise Insight Suite";
const DEMO_PLAN_NAME = "Demo Suite";
const DEFAULT_ENTERPRISE_SEATS = 12;
const DEFAULT_ENTERPRISE_ANNUAL_HOURS = 120;

const NOINDEX_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
};

type UpgradeBody = {
  seatsPurchased?: number;
  annualHoursLimit?: number;
  createStripeCustomer?: boolean;
};

function asJson(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NOINDEX_HEADERS });
}

function normalizePositiveInteger(value: unknown, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : fallback;
}

function isStripeModeCustomerMismatch(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  const stripeError = error as { code?: string; param?: string };
  return stripeError?.code === "resource_missing" && stripeError?.param === "customer" && message.includes("similar object exists");
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ companyId: string }> }) {
  const access = await getPortalAccessContext();
  if (!access || access.user.role !== "support_admin") {
    return asJson({ error: "Unauthorized" }, 401);
  }
  if (access.isPreviewMode) {
    return asJson({ error: "Support preview mode is read-only. Exit preview mode to upgrade workspaces." }, 403);
  }

  let body: UpgradeBody;
  try {
    body = (await req.json()) as UpgradeBody;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return asJson({ error: "Invalid body" }, 400);
    }
  } catch {
    return asJson({ error: "Invalid body" }, 400);
  }

  const { companyId } = await params;
  const targetCompanyId = String(companyId || "").trim();
  if (!targetCompanyId) {
    return asJson({ error: "Company id is required." }, 400);
  }

  try {
    const admin = getServiceSupabase();
    const { data: company, error: companyError } = await admin
      .from("portal_companies")
      .select("id, name, subscription_id, subscriber_type, stripe_customer_id")
      .eq("id", targetCompanyId)
      .maybeSingle();

    if (companyError) return asJson({ error: companyError.message }, 500);
    if (!company) return asJson({ error: "Workspace not found." }, 404);
    if (company.subscriber_type === "internal" || company.id === access.homeCompany.id) {
      return asJson({ error: "Internal EcoFocus workspaces cannot be upgraded from this tool." }, 400);
    }

    const { data: subscription, error: subscriptionError } = await admin
      .from("portal_subscriptions")
      .select("id, plan_name")
      .eq("id", String(company.subscription_id))
      .maybeSingle();

    if (subscriptionError) return asJson({ error: subscriptionError.message }, 500);
    if (!subscription) return asJson({ error: "Subscription record not found." }, 404);
    if (subscription.plan_name !== DEMO_PLAN_NAME) {
      return asJson({ error: `${company.name} is already on ${subscription.plan_name}.` }, 400);
    }

    const requestedSeats = normalizePositiveInteger(body.seatsPurchased, DEFAULT_ENTERPRISE_SEATS);
    const annualHoursLimit = normalizePositiveInteger(body.annualHoursLimit, DEFAULT_ENTERPRISE_ANNUAL_HOURS);

    let stripeCustomerId = company.stripe_customer_id ? String(company.stripe_customer_id) : null;
    if (body.createStripeCustomer !== false) {
      try {
        stripeCustomerId = (await ensurePortalStripeCustomer(targetCompanyId)).stripeCustomerId;
      } catch (error) {
        if (isStripeModeCustomerMismatch(error)) {
          return asJson(
            {
              error:
                "The saved Stripe customer belongs to the other Stripe mode. Clear or recreate the customer from Recovery, then run the upgrade again.",
            },
            400,
          );
        }
        throw error;
      }
    }

    const { data: upgraded, error: upgradeError } = await admin.rpc("portal_upgrade_demo_usage", {
      p_company_id: targetCompanyId,
      p_subscription_id: String(subscription.id),
      p_seats_purchased: requestedSeats,
      p_annual_hours_limit: annualHoursLimit,
      p_default_renewal_date: `${new Date().getUTCFullYear()}-12-31`,
    }).maybeSingle<{ seats_purchased: number; billing_status: string }>();

    if (upgradeError) return asJson({ error: upgradeError.message }, 500);
    if (!upgraded) {
      return asJson({ error: "The workspace plan changed during the upgrade. Refresh to see the current plan." }, 409);
    }
    const { seats_purchased: seatsPurchased, billing_status: billingStatus } = upgraded;

    await logPortalAdminAuditEvent({
      access,
      action: "workspace_upgraded_to_enterprise",
      title: company.name,
      companyId: targetCompanyId,
      entityId: `workspace-upgrade:${targetCompanyId}`,
      notes: `${company.name} upgraded from Demo Suite to Enterprise Insight Suite.`,
      metadata: {
        previousPlanName: DEMO_PLAN_NAME,
        planName: ENTERPRISE_PLAN_NAME,
        seatsPurchased,
        annualHoursLimit,
        billingStatus,
        stripeCustomerId,
      },
    });

    return asJson({
      ok: true,
      planName: ENTERPRISE_PLAN_NAME,
      seatsPurchased,
      annualHoursLimit,
      billingStatus,
      stripeCustomerId,
    });
  } catch (error) {
    return asJson(
      {
        error: error instanceof Error ? error.message : "Workspace upgrade failed.",
      },
      500,
    );
  }
}
