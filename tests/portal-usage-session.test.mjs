import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { NextRequest, NextResponse } from "next/server.js";
import ts from "typescript";
import { isDashboardSessionId } from "../lib/portal/dashboard-session.ts";

const workspace = "fixture-workspace";
const user = { id: "fixture-user" };
const dashboardId = "fixture-dashboard";
const sessionId = "ABCDE000-ABCD-4ABC-8ABC-ABCDEF000001";

const { outputText } = ts.transpileModule(
  readFileSync(new URL("../app/api/portal/usage/route.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
);

function fixture() {
  const writes = [];
  const access = {
    user,
    effectiveUser: user,
    company: { id: workspace },
    billingCompany: { id: "fixture-billing" },
    homeCompany: { id: "fixture-home" },
  };
  const modules = {
    "next/server": { NextRequest, NextResponse },
    "@/lib/portal/auth": { getPortalAccessContext: async () => access },
    "@/lib/portal/dashboard-session": { isDashboardSessionId },
    "@/lib/portal/data": {
      async getPortalDashboardsForUser(viewer, companyId) {
        assert.equal(viewer, user);
        assert.equal(companyId, workspace);
        return [{ id: dashboardId, name: "Assigned dashboard" }];
      },
      getPortalUsageAllowanceByCompany: async () => null,
    },
    "@/lib/portal/email": {},
    "@/lib/supabase/server": {
      getServiceSupabase: () => ({
        from(table) {
          assert.equal(table, "portal_usage_logs");
          return { insert: async (row) => writes.push(structuredClone(row)) };
        },
      }),
    },
  };
  const exports = {};
  runInNewContext(outputText, { exports, require: (name) => modules[name], console });

  return {
    writes,
    post(fields = {}) {
      return exports.POST(new NextRequest("https://portal.example/api/portal/usage", {
        method: "POST",
        body: JSON.stringify({ dashboardId, eventType: "viewer_session", minutesTracked: 1, ...fields }),
      }));
    },
  };
}

test("dashboard session chunks retain their additive minutes and store only the scoped session tag", async () => {
  const { post, writes } = fixture();
  const tagged = { workspaceCompanyId: workspace, dashboardSessionId: sessionId, metadata: { unchecked: true } };
  assert.equal((await post(tagged)).status, 200);
  assert.equal((await post({ ...tagged, minutesTracked: 2 })).status, 200);
  assert.equal((await post()).status, 200);

  assert.deepEqual(writes.map((row) => row.minutes_tracked), [1, 2, 1]);
  assert.deepEqual(writes.slice(0, 2).map((row) => row.metadata), Array(2).fill({ dashboardSessionId: sessionId.toLowerCase() }));
  assert.equal(writes[2].metadata, undefined);
  assert.ok(writes.every((row) => row.user_id === user.id && row.workspace_company_id === workspace && row.company_id === "fixture-billing"));
});

test("invalid tags and tagged requests from a stale workspace are rejected before writing usage", async () => {
  const { post, writes } = fixture();
  assert.equal((await post({ dashboardSessionId: sessionId, workspaceCompanyId: "other-workspace" })).status, 403);
  assert.equal((await post({ dashboardSessionId: sessionId })).status, 403);
  assert.equal((await post({ dashboardSessionId: "not-a-uuid", workspaceCompanyId: workspace })).status, 400);
  assert.equal((await post({ dashboardSessionId: sessionId, workspaceCompanyId: workspace, eventType: "viewer_opened" })).status, 400);
  assert.deepEqual(writes, []);
});
