import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { NextRequest, NextResponse } from "next/server.js";
import ts from "typescript";

function loadModule(path, modules) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, { exports, require: (name) => modules[name], process });
  return exports;
}

const { getAllowedPreviewRolesForWorkspace, PORTAL_WORKSPACE_COOKIE, PORTAL_PREVIEW_ROLE_COOKIE } =
  loadModule("../lib/portal/auth.ts", { react: { cache: (fn) => fn } });

const internal = { id: "ecofocus", subscriberType: "internal" };
const brand = { id: "client", subscriberType: "brand" };
const agency = { id: "agency", subscriberType: "agency" };
const unprovisioned = { id: "unprovisioned", subscriberType: "brand" };

function fixture({ role = "support_admin", company = internal } = {}) {
  const { POST } = loadModule("../app/api/portal/preview/route.ts", {
    "next/server": { NextRequest, NextResponse },
    "@/lib/portal/auth": {
      PORTAL_PREVIEW_ROLE_COOKIE,
      PORTAL_WORKSPACE_COOKIE,
      getAllowedPreviewRolesForWorkspace,
      getPortalAccessContext: async () => ({
        user: { role },
        accessibleCompanies: [internal, brand, agency, unprovisioned],
        company,
        homeCompany: internal,
      }),
    },
    "@/lib/portal/data": {
      getPortalSubscriptionByCompany: async (id) => id === unprovisioned.id ? null : { planName: "Demo Suite" },
    },
  });
  return (body) => POST(new NextRequest("https://portal.example/api/portal/preview", {
    method: "POST",
    body: JSON.stringify(body),
  }));
}

test("support admins can open both client views directly from their internal workspace", async () => {
  const post = fixture();
  for (const role of ["client_admin", "client_user"]) {
    const response = await post({ companyId: brand.id, role });
    assert.equal(response.status, 200);
    assert.equal(response.cookies.get(PORTAL_WORKSPACE_COOKIE)?.value, brand.id);
    assert.equal(response.cookies.get(PORTAL_PREVIEW_ROLE_COOKIE)?.value, role);
  }
  const response = await post({ companyId: agency.id, role: "agency_admin" });
  assert.equal(response.status, 200);
  assert.equal(response.cookies.get(PORTAL_WORKSPACE_COOKIE)?.value, agency.id);
  assert.equal(response.cookies.get(PORTAL_PREVIEW_ROLE_COOKIE)?.value, "agency_admin");
});

test("preview only sets cookies for an eligible role and accessible workspace with a plan", async () => {
  const post = fixture();
  for (const [companyId, role, status] of [
    ["unknown", "client_admin", 403],
    [internal.id, "client_admin", 403],
    [agency.id, "client_admin", 403],
    [brand.id, "support_admin", 403],
    [unprovisioned.id, "client_user", 409],
  ]) {
    const response = await post({ companyId, role });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("set-cookie"), null);
  }
  const response = await fixture({ role: "client_admin", company: brand })({ companyId: brand.id, role: "client_user" });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("set-cookie"), null);
});

test("changing an active preview role keeps its workspace, and exit restores the admin workspace", async () => {
  const post = fixture({ company: brand });
  const changed = await post({ role: "client_user" });
  assert.equal(changed.status, 200);
  assert.equal(changed.cookies.get(PORTAL_PREVIEW_ROLE_COOKIE)?.value, "client_user");
  assert.equal(changed.cookies.get(PORTAL_WORKSPACE_COOKIE), undefined);

  const exited = await post({ role: "off" });
  assert.equal(exited.status, 200);
  assert.equal(exited.cookies.get(PORTAL_PREVIEW_ROLE_COOKIE)?.maxAge, 0);
  assert.equal(exited.cookies.get(PORTAL_WORKSPACE_COOKIE)?.value, internal.id);
});
