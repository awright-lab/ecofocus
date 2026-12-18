import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const stubs = {
  "next/server": "export const NextResponse = Response;",
  "@/lib/portal/auth": "export const getPortalAccessContext = () => ({ user: { role: 'support_admin' }, isPreviewMode: false });",
  "@/lib/portal/admin-audit": "export const logPortalAdminAuditEvent = async () => {};",
  "@/lib/portal/data": `
    export const getPortalCompanies = () => [{ id: "client", name: "Client" }];
    export const getPortalSubscriptionByCompany = () => globalThis.demoProvisioningFixture.subscription();
  `,
  "@/lib/supabase/server": "export const getServiceSupabase = () => globalThis.demoProvisioningFixture.storage;",
};
const bundle = await build({
  stdin: {
    contents: `
      export { getPortalProvisioningMetadata, upsertPortalAccountRecords } from "./lib/portal/provisioning";
      export { POST as recover } from "./app/api/portal/admin/subscription/recovery/route";
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  plugins: [{
    name: "demo-provisioning-fixture",
    setup(plugin) {
      plugin.onResolve({ filter: /.*/ }, ({ path }) => stubs[path] ? { path, namespace: "fixture" } : undefined);
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: stubs[path] }));
    },
  }],
});
const { getPortalProvisioningMetadata, upsertPortalAccountRecords, recover } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);

test("Demo Suite checkout provisioning seeds an allowance once, and recovery guards plan changes", async (t) => {
  const writes = [];
  let currentPlan = "Demo Suite";
  let storedDemoHours;
  globalThis.demoProvisioningFixture = {
    subscription: () => ({ id: "sub-client", planName: currentPlan }),
    storage: {
      from: (table) => ({
        upsert: (values, options) => {
          writes.push({ table, values, options });
          if (table === "portal_demo_usage_allowances" && (!options.ignoreDuplicates || storedDemoHours === undefined)) {
            storedDemoHours = values.annual_hours_limit;
          }
          return { error: null };
        },
        update: (values) => {
          const filters = {};
          const query = {
            eq: (field, value) => {
              filters[field] = value;
              if (table === "portal_companies") {
                writes.push({ table, values, filters });
                return { error: null };
              }
              return query;
            },
            select: () => query,
            maybeSingle: () => {
              assert.equal(filters.plan_name, currentPlan);
              writes.push({ table, values, filters });
              return { data: { id: "sub-client" }, error: null };
            },
          };
          return query;
        },
      }),
    },
  };
  t.after(() => { delete globalThis.demoProvisioningFixture; });

  const checkout = {
    metadata: {
      portalPlanName: "Demo Suite",
      portalCompanyId: "client",
      portalCompanyName: "Client",
      portalDashboardSlug: "demo",
      portalDisplayrEmbedUrl: "https://app.displayr.com/Dashboard?project_id=123",
      portalAdminEmail: "admin@example.com",
    },
  };
  const { account } = getPortalProvisioningMetadata(checkout);
  assert.equal(account.renewalDate, null);
  await upsertPortalAccountRecords(account);
  assert.deepEqual(writes.pop(), {
    table: "portal_demo_usage_allowances",
    values: { company_id: "client", annual_hours_limit: 5 },
    options: { onConflict: "company_id", ignoreDuplicates: true },
  });
  assert.equal(storedDemoHours, 5);
  storedDemoHours = 9;
  await upsertPortalAccountRecords(account);
  assert.equal(storedDemoHours, 9);

  writes.length = 0;
  await upsertPortalAccountRecords({ ...account, planName: "Enterprise Insight Suite" });
  assert.ok(!writes.some(({ table }) => table === "portal_demo_usage_allowances"));

  const recovery = (planName) => recover(new Request("https://portal.fixture.example/api/portal/admin/subscription/recovery", {
    method: "POST",
    body: JSON.stringify({
      companyId: "client",
      planName,
      subscriptionStatus: "active",
      billingStatus: "paid",
      renewalDate: "2027-12-31",
    }),
  }));
  writes.length = 0;
  assert.equal((await recovery("Enterprise Insight Suite")).status, 409);
  assert.equal(writes.length, 0);
  assert.equal((await recovery("Demo Suite")).status, 200);
  assert.equal(writes.find(({ table }) => table === "portal_subscriptions").values.billing_status, "paid");

  currentPlan = "Enterprise Insight Suite";
  writes.length = 0;
  assert.equal((await recovery("Demo Suite")).status, 409);
  assert.equal(writes.length, 0);
  assert.equal((await recovery("Client Portal Access")).status, 200);
  assert.equal(writes.find(({ table }) => table === "portal_subscriptions").values.plan_name, "Client Portal Access");
});
