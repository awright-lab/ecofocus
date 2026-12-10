import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { NextRequest, NextResponse } from "next/server.js";
import ts from "typescript";

const portalHost = "portal.ecofocusresearch.com";
const portalOrigin = `https://${portalHost}`;
const apexHost = "ecofocusresearch.com";
const netlifyHost = "internal.netlify.example";
const companyId = "test-workspace";
const accessContext = {
  user: { id: "support-admin", role: "support_admin" },
  session: { id: "admin-session" },
  isPreviewMode: false,
};
const details = {
  name: "2026 Shopper Insights & Trends",
  description: "Research overview",
  accessTag: "Research",
  embedAccess: "public_link",
  availableToAll: false,
};
const baseSlug = "2026-shopper-insights-trends";

function loadFixture() {
  let access = accessContext;
  const dashboards = new Map();
  const writes = [];
  const audits = [];

  function catalogQuery() {
    const filters = [];
    let operation = "select";
    let values;
    const query = {
      select: () => query,
      limit: () => query,
      eq(column, value) {
        filters.push([column, value]);
        return query;
      },
      insert(row) {
        operation = "insert";
        values = row;
        return query;
      },
      update(row) {
        operation = "update";
        values = row;
        return query;
      },
      single: async () => execute(true),
      maybeSingle: async () => execute(true),
      then: (resolve) => Promise.resolve(execute(false)).then(resolve),
    };
    function execute(single) {
      let rows = Array.from(dashboards.values()).filter((row) => filters.every(([column, value]) => row[column] === value));
      if (operation === "insert") {
        writes.push({ operation, values });
        if (dashboards.has(values.slug) || [...dashboards.values()].some((row) => row.id === values.id)) {
          return { data: null, error: { code: "23505", message: "duplicate dashboard slug" } };
        }
        dashboards.set(values.slug, { ...values });
        rows = [dashboards.get(values.slug)];
      } else if (operation === "update") {
        writes.push({ operation, values, filters });
        rows = rows.map((row) => {
          const updated = { ...row, ...values };
          dashboards.delete(row.slug);
          dashboards.set(updated.slug, updated);
          return updated;
        });
      }
      return { data: single ? rows[0] ?? null : rows, error: null };
    }
    return query;
  }

  const stubs = {
    "next/server": { NextRequest, NextResponse },
    "@/lib/portal/auth": { getPortalAccessContext: async () => access },
    "@/lib/portal/admin-audit": { logPortalAdminAuditEvent: async (event) => audits.push(event) },
    "@/lib/portal/data": {
      getPortalCompanies: async () => [{ id: companyId }],
      getPortalDashboardCatalog: async () => [...dashboards.values()],
      getPortalDashboardConfigsByCompany: async () => [],
      getPortalAnyActiveDashboardConfigBySlug: async () => null,
    },
    "@/lib/supabase/server": {
      getServiceSupabase: () => ({
        from(table) {
          assert.equal(table, "portal_dashboards");
          return catalogQuery();
        },
        async rpc(operation, values) {
          assert.equal(operation, "portal_save_dashboard_assignment");
          writes.push({ operation, values });
          return { error: null };
        },
      }),
    },
  };
  function load(path) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const exports = {};
    vm.runInNewContext(outputText, {
      exports,
      require: (name) => stubs[name] ?? load(name.startsWith("@/") ? `../${name.slice(2)}.ts` : `../lib/portal/${name.slice(2)}.ts`),
      console,
      Headers,
      Request,
      Response,
      URL,
      process: { env: { NODE_ENV: "production", PORTAL_HOSTNAME: portalHost } },
    }, { filename: path });
    return exports;
  }

  return {
    catalog: load("../app/api/portal/dashboard-catalog/route.ts"),
    config: load("../app/api/portal/dashboard-configs/route.ts"),
    dashboards,
    writes,
    audits,
    useAccess(next) { access = next; },
  };
}

function writeRequest(route, {
  origin = portalOrigin,
  forwardHost = portalHost,
  method = "POST",
  body = details,
} = {}) {
  return new NextRequest(`http://${netlifyHost}/api/portal/${route}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Host: netlifyHost,
      ...(forwardHost ? { "X-Forwarded-Host": forwardHost, "X-Forwarded-Proto": "https" } : {}),
      ...(origin == null ? {} : { Origin: origin }),
    },
    body: JSON.stringify(body),
  });
}

test("creates a slug from the name and preserves existing dashboards on a collision", async () => {
  const { catalog, dashboards } = loadFixture();
  const first = await catalog.POST(writeRequest("dashboard-catalog"));
  assert.equal(first.ok, true);
  assert.equal((await first.json()).slug, baseSlug);
  const original = { ...dashboards.get(baseSlug) };

  const responses = await Promise.all(["Second dashboard", "Third dashboard"].map((description) =>
    catalog.POST(writeRequest("dashboard-catalog", { body: { ...details, description } })),
  ));
  const slugs = new Set([baseSlug]);
  for (const response of responses) {
    assert.equal(response.ok, true, JSON.stringify(await response.clone().json()));
    slugs.add((await response.json()).slug);
  }
  assert.equal(slugs.size, 3);
  assert.equal(dashboards.size, 3);
  assert.deepEqual(dashboards.get(baseSlug), original);
});

test("renaming an existing dashboard keeps its slug and ID", async () => {
  const { catalog, dashboards, audits } = loadFixture();
  await catalog.POST(writeRequest("dashboard-catalog"));
  const { id } = dashboards.get(baseSlug);
  const name = "Renamed shopper dashboard";
  const response = await catalog.PATCH(writeRequest("dashboard-catalog", {
    method: "PATCH",
    body: { ...details, slug: baseSlug, name },
  }));
  assert.equal(response.ok, true);
  assert.equal((await response.json()).slug, baseSlug);
  assert.equal(dashboards.size, 1);
  assert.equal(dashboards.get(baseSlug).id, id);
  assert.equal(dashboards.get(baseSlug).name, name);
  assert.equal(audits.at(-1).action, "dashboard_catalog_updated");
});

test("accepts matching HTTPS origins when the runtime URL is the internal Netlify host", async () => {
  const { catalog, config, writes } = loadFixture();
  for (const [origin, forwardHost] of [
    [portalOrigin, portalHost],
    [portalOrigin, null],
    [`https://${apexHost}`, apexHost],
    [`https://www.${apexHost}`, `www.${apexHost}`],
  ]) {
    const saved = await catalog.POST(writeRequest("dashboard-catalog", { origin, forwardHost }));
    assert.equal(saved.ok, true, `Catalog denied ${origin}`);
    const { slug } = await saved.json();
    const response = await config.POST(writeRequest("dashboard-configs", {
      origin,
      forwardHost,
      body: {
        companyId,
        dashboardSlug: slug,
        isActive: true,
        displayrEmbedUrl: "https://displayr.example/dashboard",
      },
    }));
    assert.equal(response.ok, true, `Assignment denied ${origin}`);
    assert.equal(writes.at(-1).operation, "portal_save_dashboard_assignment");
    assert.equal(writes.at(-1).values.p_dashboard_slug, slug);
  }
});

test("rejects missing, opaque, foreign, and mismatched origins before writing", async () => {
  const { catalog, config, writes } = loadFixture();
  for (const [origin, forwardHost] of [
    [null, portalHost],
    ["null", portalHost],
    ["https://unrelated.example", portalHost],
    [portalOrigin, apexHost],
    [`https://${apexHost}`, portalHost],
  ]) {
    for (const [name, route] of [["dashboard-catalog", catalog], ["dashboard-configs", config]]) {
      const response = await route.POST(writeRequest(name, { origin, forwardHost }));
      assert.equal(response.status, 403, `Unexpected write status for ${name} from ${origin}`);
      assert.equal(writes.length, 0);
    }
  }
});

test("anonymous, non-admin, and preview sessions cannot write the catalog", async () => {
  const { catalog, writes, useAccess } = loadFixture();
  for (const access of [
    null,
    { ...accessContext, user: { id: "client-user", role: "client_user" } },
    { ...accessContext, isPreviewMode: true },
  ]) {
    useAccess(access);
    const response = await catalog.POST(writeRequest("dashboard-catalog"));
    assert([401, 403].includes(response.status));
    assert.equal(writes.length, 0);
  }
});
