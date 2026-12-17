import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { NextRequest, NextResponse } from "next/server.js";
import ts from "typescript";
import { isDashboardSessionId } from "../lib/portal/dashboard-session.ts";
import { getPortalOrigin, hasPortalWriteOrigin } from "../lib/portal/host.ts";

const portalOrigin = getPortalOrigin();
const serverNow = Date.parse("2026-12-17T00:42:15.000Z");
const workspaceCompanyId = "fixture-workspace";
const dashboardId = "assigned-dashboard";
const dashboardSessionId = "ABCDE000-ABCD-4ABC-8ABC-ABCDEF000001";
const requestBody = { workspaceCompanyId, dashboardId, dashboardSessionId, overdueMs: 1500 };

const { outputText } = ts.transpileModule(
  readFileSync(new URL("../app/api/portal/usage/timeout/route.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
);

function fixture() {
  const access = {
    user: { id: "actual-user", role: "agency_user" },
    effectiveUser: { id: "actual-user", role: "agency_user", companyId: workspaceCompanyId },
    company: { id: workspaceCompanyId },
    isPreviewMode: false,
    session: { id: "verified-auth-user" },
  };
  const state = { access, dashboardChecks: 0, dbCalls: 0, authCalls: 0, dbError: null };
  const markers = new Map();
  const modules = {
    "next/server": { NextRequest, NextResponse },
    "@/lib/portal/auth": { getPortalAccessContext: async () => { state.authCalls++; return state.access; } },
    "@/lib/portal/dashboard-session": { isDashboardSessionId },
    "@/lib/portal/data": {
      async getPortalDashboardsForUser(user, companyId) {
        state.dashboardChecks++;
        assert.equal(user, access.effectiveUser);
        assert.equal(companyId, workspaceCompanyId);
        return [{ id: dashboardId }];
      },
    },
    "@/lib/portal/host": { hasPortalWriteOrigin },
    "@/lib/supabase/server": {
      getServiceSupabase() {
        state.dbCalls++;
        return {
          from(table) {
            assert.equal(table, "portal_dashboard_session_timeouts");
            return {
              async upsert(row, options) {
                assert.deepEqual(structuredClone(options), {
                  onConflict: "workspace_company_id,user_id,dashboard_id,dashboard_session_id",
                  ignoreDuplicates: true,
                });
                if (state.dbError) return { error: state.dbError };

                const key = [row.workspace_company_id, row.user_id, row.dashboard_id, row.dashboard_session_id].join(":");
                if (!markers.has(key)) markers.set(key, structuredClone(row));
                return { error: null };
              },
            };
          },
        };
      },
    },
  };
  const exports = {};
  class FixtureDate extends Date { static now() { return serverNow; } }
  runInNewContext(outputText, { exports, require: (name) => modules[name], Buffer, Date: FixtureDate });

  return {
    state,
    markers,
    post(data = requestBody, { url = portalOrigin, origin = portalOrigin, contentType = "application/json", forwardedHost } = {}) {
      const headers = { "Content-Type": contentType };
      if (origin) headers.Origin = origin;
      if (forwardedHost) headers["X-Forwarded-Host"] = forwardedHost;
      return exports.POST(new NextRequest(`${url}/api/portal/usage/timeout`, {
        method: "POST", headers, body: typeof data === "string" ? data : JSON.stringify(data),
      }));
    },
  };
}

test("inactivity evidence records the server-relative deadline once without writing usage", async () => {
  const { post, markers, state } = fixture();
  const accepted = await post(requestBody, {
    url: "https://internal-proxy.example",
    forwardedHost: new URL(portalOrigin).host,
  });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await accepted.json(), { accepted: true });
  assert.equal((await post({ ...requestBody, overdueMs: 500 })).status, 200);
  assert.deepEqual([...markers.values()], [{
    workspace_company_id: workspaceCompanyId,
    user_id: "actual-user",
    dashboard_id: dashboardId,
    dashboard_session_id: dashboardSessionId.toLowerCase(),
    timed_out_at: "2026-12-17T00:42:13.500Z",
    reason: "inactivity",
  }]);

  state.dbError = { message: "private storage error" };
  const unavailable = await post();
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { accepted: false });
});

test("inactivity writes require same-origin bounded JSON and actual workspace entitlement", async () => {
  const { post, state, markers } = fixture();
  assert.equal((await post(requestBody, { origin: null })).status, 403);
  assert.equal((await post(requestBody, { origin: "https://other.example" })).status, 403);
  assert.equal((await post(requestBody, { contentType: "text/plain" })).status, 415);
  assert.equal((await post("invalid json")).status, 400);
  assert.equal((await post("x".repeat(2049))).status, 413);
  for (const data of [
    { reason: "dashboard_expired" }, { timedOutAt: "2026-12-17T00:42:13.500Z" },
    { dashboardSessionId: "ABCDE000-ABCD-3ABC-8ABC-ABCDEF000001" },
    { overdueMs: -1 }, { overdueMs: 1.5 }, { overdueMs: "0" }, { overdueMs: 2_592_000_001 },
  ]) assert.equal((await post({ ...requestBody, ...data })).status, 400);
  assert.equal(state.authCalls, 0);

  const actualAccess = state.access;
  state.access = null;
  assert.equal((await post()).status, 401);
  state.access = { ...actualAccess, session: null };
  assert.equal((await post()).status, 401);
  state.access = { ...actualAccess, isPreviewMode: true };
  assert.equal((await post()).status, 403);
  state.access = { ...actualAccess, user: { id: "support", role: "support_admin" } };
  assert.equal((await post()).status, 403);
  state.access = actualAccess;
  assert.equal((await post({ ...requestBody, workspaceCompanyId: "other-workspace" })).status, 403);
  assert.equal(state.dashboardChecks, 0);
  assert.equal((await post({ ...requestBody, dashboardId: "unassigned-dashboard" })).status, 403);
  assert.equal(state.dashboardChecks, 1);
  assert.equal(state.dbCalls, 0);
  assert.equal(markers.size, 0);
});
