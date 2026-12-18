import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { NextRequest, NextResponse } from "next/server.js";
import ts from "typescript";
import { getDashboardUsagePool } from "../lib/portal/usage-pool.ts";

const { outputText } = ts.transpileModule(
  readFileSync(new URL("../app/api/portal/displayr/embed/route.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
);

function viewer({ tag, demoLocked = false, preview = false }) {
  const registers = [];
  const access = {
    session: {}, user: { id: "viewer" }, effectiveUser: { id: "viewer" },
    effectiveRole: "client_user", isPreviewMode: preview,
    company: { id: "workspace" }, billingCompany: { id: "home" }, subscription: { planName: "Enterprise Insight Suite" },
  };
  const exports = {};
  const modules = {
    "next/server": { NextRequest, NextResponse },
    "@/lib/portal/auth": { getPortalAccessContext: async () => access },
    "@/lib/portal/displayr": {
      verifyDisplayrEmbedToken: () => ({
        userId: "viewer", viewerCompanyId: "workspace", targetCompanyId: "workspace",
        dashboardSlug: "fixture", usageSessionId: "00000000-0000-4000-8000-000000000001",
      }),
      resolveDisplayrEmbedUrl: async () => "https://app.displayr.com/Dashboard?project_id=1",
      logDisplayrEmbedRedirectEvent: async () => {},
    },
    "@/lib/portal/displayr-enrollment": {
      getDisplayrEnrollment: async () => ({ gateway: false }), hasDisplayrManagedHistory: async () => false,
    },
    "@/lib/portal/data": {
      getPortalDashboardForUser: async () => ({ id: "report", accessTag: tag }),
      getPortalUsageStatus: async (_user, pool) => ({ isLocked: pool === "demo" && demoLocked }),
    },
    "@/lib/portal/dashboard-usage-session": {
      registerDashboardUsageSession: async (scope, company, pool) => {
        registers.push({ ...structuredClone(scope), company, pool });
        return pool;
      },
    },
    "@/lib/portal/usage-pool": { getDashboardUsagePool },
  };
  runInNewContext(outputText, { exports, require: (name) => modules[name] ?? {}, console });
  return { registers, launch: () => exports.GET(new NextRequest("https://portal.example/api/portal/displayr/embed?token=fixture")) };
}

test("opening a demo dashboard checks its workspace allowance and registers the signed visit", async () => {
  const blocked = viewer({ tag: "Demo", demoLocked: true });
  assert.equal((await blocked.launch()).status, 403);
  assert.deepEqual(blocked.registers, []);
  const demo = viewer({ tag: " Demo " });
  assert.equal((await demo.launch()).status, 307);
  assert.deepEqual(demo.registers, [{
    workspaceCompanyId: "workspace", userId: "viewer", dashboardId: "report",
    sessionId: "00000000-0000-4000-8000-000000000001", company: "workspace", pool: "demo",
  }]);
});

test("exhausted demo hours leave licensed launches and read-only previews independent", async () => {
  const licensed = viewer({ tag: "Licensed", demoLocked: true });
  assert.equal((await licensed.launch()).status, 307);
  assert.equal(licensed.registers[0].pool, "licensed");
  assert.equal(licensed.registers[0].company, "home");
  const preview = viewer({ tag: "Demo", demoLocked: true, preview: true });
  assert.equal((await preview.launch()).status, 307);
  assert.deepEqual(preview.registers, []);
});
