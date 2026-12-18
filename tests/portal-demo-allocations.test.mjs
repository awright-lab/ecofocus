import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const stubs = {
  "next/server": "export const NextResponse = Response;",
  "@/lib/portal/auth": "export const getPortalAccessContext = () => globalThis.demoAllocationFixture.access;",
  "@/lib/portal/data": "export const getPortalTeamMembersByCompany = id => globalThis.demoAllocationFixture.teams[id] ?? [];",
  "@/lib/portal/team-hour-activity": `
    export const canManageTeamHours = (user, companyId) =>
      globalThis.demoAllocationFixture.isWorkspaceAdmin && user.id === "manager" && companyId === "client";
  `,
  "@/lib/supabase/server": "export const getServiceSupabase = () => globalThis.demoAllocationFixture.storage;",
};
const bundle = await build({
  entryPoints: ["app/api/portal/usage/allocations/route.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  plugins: [{
    name: "demo-allocations-fixture",
    setup(plugin) {
      plugin.onResolve({ filter: /.*/ }, ({ path }) => stubs[path] ? { path, namespace: "fixture" } : undefined);
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: stubs[path] }));
    },
  }],
});
const { POST } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);

test("team Demo assignments respect the workspace and Demo allowance without changing Licensed assignments", async (t) => {
  const writes = [];
  const access = {
    company: { id: "client" }, effectiveRole: "client_admin", isPreviewMode: false,
    user: { id: "manager" },
    subscription: { planName: "Enterprise Insight Suite" },
  };
  const fixture = {
    access: { ...access },
    teams: {
      client: [{ id: "member", role: "client_user" }, { id: "manager", role: "client_admin" }],
      other: [{ id: "outside", role: "client_user" }],
    },
    demoHoursAvailable: true,
    isWorkspaceAdmin: true,
    storage: {
      rpc: async (name, values) => {
        writes.push({ name, values });
        return { data: fixture.demoHoursAvailable, error: null };
      },
      from: (name) => ({ upsert: async (values) => {
        writes.push({ name, values });
        return { error: null };
      } }),
    },
  };
  globalThis.demoAllocationFixture = fixture;
  t.after(() => { delete globalThis.demoAllocationFixture; });

  async function allocate(override, expectedStatus) {
    const response = await POST(new Request("https://portal.fixture.example/api/portal/usage/allocations", {
      method: "POST",
      body: JSON.stringify({ userId: "member", allocatedHours: 2, usagePool: "demo", ...override }),
    }));
    assert.equal(response.status, expectedStatus);
    return response.json();
  }

  await allocate({}, 200);
  assert.deepEqual(writes.pop(), {
    name: "portal_set_demo_usage_allocation",
    values: { p_company_id: "client", p_user_id: "member", p_allocated_hours: 2 },
  });
  fixture.demoHoursAvailable = false;
  assert.match((await allocate({ allocatedHours: 9 }, 409)).error, /exceeds the company’s Demo allowance/);
  assert.equal(writes.pop().name, "portal_set_demo_usage_allocation");

  await allocate({ usagePool: undefined }, 200);
  const licensed = writes.pop();
  assert.equal(licensed.name, "portal_usage_allocations");
  assert.equal(licensed.values.allocated_hours, 2);

  await allocate({ userId: "outside" }, 404);
  await allocate({ userId: "manager" }, 400);
  await allocate({ allocatedHours: 1.5 }, 400);
  await allocate({ usagePool: "trial" }, 400);
  fixture.isWorkspaceAdmin = false;
  await allocate({}, 403);
  fixture.isWorkspaceAdmin = true;
  fixture.access = { ...access, isPreviewMode: true };
  await allocate({}, 403);
  fixture.access = { ...access, subscription: { planName: "Demo Suite" } };
  await allocate({ usagePool: "licensed" }, 400);
  assert.deepEqual(writes, []);
});
