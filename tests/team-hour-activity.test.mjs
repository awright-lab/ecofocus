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

test("Team hour activity checks workspace-specific admin access and pages scoped dashboard sessions", async (t) => {
  const requests = [];
  let rows = [];
  let fail = false;
  globalThis.teamHourActivityFixture = createClient("https://fixture.example", "fixture-key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: async (url, init) => {
        requests.push({ url: new URL(url), body: init?.body ? JSON.parse(init.body) : null });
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
  const membershipRequest = requests.pop().url;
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
  const startedAt = "2026-12-16T23:24:18.123456+00:00";
  const endedAt = "2026-12-16T23:56:18.123456+00:00";
  rows = Array.from({ length: 26 }, (_, index) => ({
    id: `4ff34491-e094-497a-b30f-${String(26 - index).padStart(12, "0")}`,
    started_at: startedAt,
    ended_at: endedAt,
    dashboard_name: "Private dashboard",
    minutes_tracked: 32,
    timed_out_at: index === 0 ? "2026-12-17T00:11:18.123456+00:00" : null,
    timeout_reason: index === 0 ? "dashboard_expired" : null,
    notes: "internal details",
  }));

  const first = await getTeamMemberHourActivity(workspaceId, "member-id");
  assert.equal(first.entries.length, 25);
  assert.deepEqual(first.entries[0], {
    id: rows[0].id, dashboardName: "Private dashboard", startedAt, endedAt, minutesTracked: 32,
    timedOutAt: rows[0].timed_out_at, timeoutReason: "dashboard_expired",
  });
  assert.equal(first.entries[1].timedOutAt, null);
  assert.equal(first.entries[1].timeoutReason, null);
  assert.equal(first.hasCursor, false);
  assert.ok(first.nextCursor);
  assert.equal(requests.length, 1);
  const usageRequest = requests.pop();
  assert.equal(usageRequest.url.pathname, "/rest/v1/rpc/portal_team_hour_sessions_with_timeout");
  assert.deepEqual(usageRequest.body, {
    p_workspace_company_id: workspaceId,
    p_user_id: "member-id",
    p_before_ended_at: null,
    p_before_id: null,
  });

  const boundaryId = rows[24].id;
  rows = [rows[25]];
  const second = await getTeamMemberHourActivity(workspaceId, "member-id", first.nextCursor);
  assert.equal(second.entries.length, 1);
  assert.equal(second.nextCursor, null);
  assert.equal(second.hasCursor, true);
  assert.deepEqual(requests.pop().body, {
    p_workspace_company_id: workspaceId,
    p_user_id: "member-id",
    p_before_ended_at: endedAt,
    p_before_id: boundaryId,
  });

  for (const value of [["session", "2026-02-30T00:00:00Z", boundaryId], [endedAt, boundaryId]]) {
    const invalidCursor = Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
    assert.equal((await getTeamMemberHourActivity(workspaceId, "member-id", invalidCursor)).hasCursor, false);
    assert.equal(requests.pop().body.p_before_ended_at, null);
  }

  fail = true;
  assert.equal(await getTeamMemberHourActivity(workspaceId, "member-id"), null);
});
