import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["lib/portal/team-hour-activity.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  plugins: [{
    name: "team-hour-activity-fixture",
    setup(plugin) {
      plugin.onResolve({ filter: /^@\/lib\/supabase\/server$/ }, () => ({ path: "db", namespace: "fixture" }));
      plugin.onResolve({ filter: /^@\/lib\/portal\/dev-auth$/ }, () => ({ path: "auth", namespace: "fixture" }));
      plugin.onLoad({ filter: /^db$/, namespace: "fixture" }, () => ({
        contents: "export const getServiceSupabase = () => globalThis.teamHourActivityFixture;",
      }));
      plugin.onLoad({ filter: /^auth$/, namespace: "fixture" }, () => ({
        contents: "export const getPortalDevUsageOverrideFromCookies = () => null;",
      }));
    },
  }],
});

const moduleUrl = `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`;
const { canViewTeamHourActivity, getTeamMemberHourActivity } = await import(moduleUrl);

test("Team hour activity checks workspace-specific admin access and pages scoped dashboard minutes", async (t) => {
  const requests = [];
  let rows = [];
  let fail = false;
  globalThis.teamHourActivityFixture = createClient("https://fixture.example", "fixture-key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: async (url) => {
        requests.push(new URL(url));
        return fail ? Response.json({ message: "fixture failure" }, { status: 403 }) : Response.json(rows);
      },
    },
  });
  t.after(() => { delete globalThis.teamHourActivityFixture; });

  const admin = { id: "admin", role: "agency_admin", companyId: "legacy-assignment", homeCompanyId: "home", status: "active" };
  assert.equal(await canViewTeamHourActivity(admin, "home"), true);
  assert.equal(await canViewTeamHourActivity({ ...admin, role: "support_admin" }, "another-workspace"), true);
  assert.equal(await canViewTeamHourActivity({ ...admin, role: "agency_user" }, "home"), false);
  assert.equal(await canViewTeamHourActivity({ ...admin, status: "inactive" }, "home"), false);
  assert.equal(requests.length, 0);

  assert.equal(await canViewTeamHourActivity(admin, "legacy-assignment"), false);
  const membershipRequest = requests.pop();
  assert.equal(membershipRequest.pathname, "/rest/v1/portal_workspace_memberships");
  assert.deepEqual(Object.fromEntries(membershipRequest.searchParams), {
    select: "id",
    user_id: "eq.admin",
    workspace_company_id: "eq.legacy-assignment",
    membership_role: "eq.workspace_admin",
    visibility_scope: "eq.full",
  });
  rows = [{ id: "verified-membership" }];
  assert.equal(await canViewTeamHourActivity(admin, "legacy-assignment"), true);
  fail = true;
  assert.equal(await canViewTeamHourActivity(admin, "legacy-assignment"), false);
  fail = false;
  requests.length = 0;

  const workspaceId = 'company.ex"am\\ple';
  const workspaceFilter = String.raw`workspace_company_id.eq."company.ex\"am\\ple",and(workspace_company_id.is.null,company_id.eq."company.ex\"am\\ple")`;
  const recordedAt = "2026-12-16T23:56:18.123456+00:00";
  rows = Array.from({ length: 26 }, (_, index) => ({
    id: `4ff34491-e094-497a-b30f-${String(26 - index).padStart(12, "0")}`,
    event_at: recordedAt,
    dashboard_name: "Private dashboard",
    minutes_tracked: 1,
    notes: "internal details",
  }));

  const first = await getTeamMemberHourActivity(workspaceId, "member-id");
  assert.equal(first.entries.length, 25);
  assert.deepEqual(first.entries[0], { id: rows[0].id, dashboardName: "Private dashboard", recordedAt, minutesTracked: 1 });
  assert.equal(first.hasCursor, false);
  assert.ok(first.nextCursor);
  assert.equal(requests.length, 1);
  const usageRequest = requests.pop();
  assert.equal(usageRequest.pathname, "/rest/v1/portal_usage_logs");
  assert.deepEqual(Object.fromEntries(usageRequest.searchParams), {
    select: "id,dashboard_name,event_at,minutes_tracked",
    user_id: "eq.member-id",
    event_type: "eq.viewer_session",
    source: "eq.portal_runtime",
    minutes_tracked: "gt.0",
    or: `(${workspaceFilter})`,
    order: "event_at.desc,id.desc",
    limit: "26",
  });

  const boundaryId = rows[24].id;
  rows = [rows[25]];
  const second = await getTeamMemberHourActivity(workspaceId, "member-id", first.nextCursor);
  assert.equal(second.entries.length, 1);
  assert.equal(second.nextCursor, null);
  assert.equal(second.hasCursor, true);
  assert.equal(requests.pop().searchParams.get("or"),
    `(and(or(${workspaceFilter}),or(event_at.lt."${recordedAt}",and(event_at.eq."${recordedAt}",id.lt."${boundaryId}"))))`);

  const invalidCursor = Buffer.from(JSON.stringify(["2026-02-30T00:00:00Z", boundaryId]), "utf8").toString("base64url");
  assert.equal((await getTeamMemberHourActivity(workspaceId, "member-id", invalidCursor)).hasCursor, false);
  assert.equal(requests.pop().searchParams.get("or"), `(${workspaceFilter})`);

  fail = true;
  assert.equal(await getTeamMemberHourActivity(workspaceId, "member-id"), null);
});
