import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["lib/portal/data.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  plugins: [{
    name: "billed-usage-fixture",
    setup(plugin) {
      plugin.onResolve({ filter: /^@\/lib\/supabase\/server$/ }, () => ({ path: "db", namespace: "fixture" }));
      plugin.onResolve({ filter: /^@\/lib\/portal\/dev-auth$/ }, () => ({ path: "auth", namespace: "fixture" }));
      plugin.onLoad({ filter: /^db$/, namespace: "fixture" }, () => ({
        contents: "export const getServiceSupabase = () => globalThis.billedUsageFixture;",
      }));
      plugin.onLoad({ filter: /^auth$/, namespace: "fixture" }, () => ({
        contents: "export const getPortalDevUsageOverrideFromCookies = () => null;",
      }));
    },
  }],
});
const moduleUrl = `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`;
const { getPortalBilledUsageMinutes, getPortalUsageStatus } = await import(moduleUrl);

test("portal balances use full billed usage at minute precision and fall back during migration rollout", async (t) => {
  const requests = [];
  let hasAggregate = true;
  let demoMinutes = 90;
  let demoHoursAssigned = 2;
  globalThis.billedUsageFixture = createClient("https://fixture.example", "fixture-key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: async (url, init) => {
        const request = new URL(url);
        requests.push({ url: request, body: init.body ? JSON.parse(init.body) : null });
        switch (request.pathname) {
          case "/rest/v1/portal_companies":
            return Response.json([{ id: "billing", name: "Company", subscriber_type: "brand" }]);
          case "/rest/v1/portal_usage_allocations":
            return Response.json([{ company_id: "billing", user_id: "member", allocated_hours: 40 }]);
          case "/rest/v1/portal_usage_allowances":
            return Response.json([{
              company_id: "billing", annual_hours_limit: 50, hours_used: 2,
              period_start: "2026-01-01", period_end: "2026-12-31",
            }]);
          case "/rest/v1/portal_demo_usage_allowances":
            return Response.json([{ company_id: "other-workspace", annual_hours_limit: 3, hours_used: 1 }]);
          case "/rest/v1/portal_demo_usage_allocations":
            return Response.json([{ company_id: "other-workspace", user_id: "member", allocated_hours: demoHoursAssigned }]);
          case "/rest/v1/rpc/portal_billed_usage_minutes_by_pool":
            return hasAggregate
              ? JSON.parse(init.body).p_usage_pool === "demo"
                ? Response.json([{ total_minutes: demoMinutes, minutes_by_user: { member: 45, other: demoMinutes - 45 } }])
                : Response.json([{ total_minutes: 2102, minutes_by_user: { member: 2101, other: 1 } }])
              : Response.json({ message: "Function not found" }, { status: 404 });
          case "/rest/v1/portal_usage_logs":
            return Response.json([{ minutes_tracked: 2399 }]);
          default:
            throw new Error(`Unexpected fixture request ${request.pathname}`);
        }
      },
    },
  });
  t.after(() => { delete globalThis.billedUsageFixture; });

  const user = { id: "member", homeCompanyId: "billing", companyId: "other-workspace", role: "client_user" };
  const member = await getPortalUsageStatus(user);
  assert.equal(member.hoursUsedDisplay, "35h 1m");
  assert.equal(member.hoursRemainingDisplay, "4h 59m");
  assert.equal(member.isLocked, false);

  const company = await getPortalUsageStatus({ ...user, role: "client_admin" });
  assert.equal(company.hoursUsedDisplay, "37h 2m");
  assert.equal(company.hoursRemainingDisplay, "12h 58m");
  assert.equal(company.isLocked, false);
  const aggregateRequests = requests.filter(({ url }) => url.pathname.includes("/rpc/"));
  assert.equal(aggregateRequests.length, 2);
  for (const { body } of aggregateRequests) {
    assert.deepEqual(body, {
      p_company_id: "billing", p_period_start: "2026-01-01", p_period_end: "2026-12-31", p_usage_pool: "licensed",
    });
  }
  assert.ok(!requests.some(({ url }) => url.pathname === "/rest/v1/portal_usage_logs"));

  const demo = await getPortalUsageStatus(user, "demo");
  assert.equal(demo.hoursUsedDisplay, "0h 45m");
  assert.equal(demo.hoursRemainingDisplay, "0h 30m");
  assert.equal(demo.isLocked, false);
  assert.equal(requests.at(-1).body.p_company_id, "other-workspace");
  demoMinutes = 120;
  assert.equal((await getPortalUsageStatus(user, "demo")).lockReason, "exhausted");
  assert.equal((await getPortalUsageStatus(user)).isLocked, false);
  demoHoursAssigned = 0;
  assert.equal((await getPortalUsageStatus(user, "demo")).lockReason, "no_allocation");
  assert.equal((await getPortalUsageStatus(user, "licensed", { demoSuite: true })).lockReason, "demo_suite");

  hasAggregate = false;
  assert.equal(await getPortalBilledUsageMinutes("billing", null), null);
  const fallback = await getPortalUsageStatus(user);
  assert.equal(fallback.hoursUsedDisplay, "39h 59m");
  assert.equal(fallback.hoursRemainingDisplay, "0h 1m");
  assert.equal(fallback.isLocked, false);
  const { url } = requests.at(-1);
  assert.equal(url.pathname, "/rest/v1/portal_usage_logs");
  assert.equal(url.searchParams.get("company_id"), "eq.billing");
  assert.equal(url.searchParams.get("user_id"), "eq.member");
});
