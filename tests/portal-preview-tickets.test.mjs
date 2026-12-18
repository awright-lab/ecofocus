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
    name: "support-preview-fixture",
    setup(plugin) {
      plugin.onResolve({ filter: /^@\/lib\/supabase\/server$/ }, () => ({ path: "db", namespace: "fixture" }));
      plugin.onResolve({ filter: /^@\/lib\/portal\/dev-auth$/ }, () => ({ path: "auth", namespace: "fixture" }));
      plugin.onLoad({ filter: /^db$/, namespace: "fixture" }, () => ({
        contents: "export const getServiceSupabase = () => globalThis.portalPreviewFixture;",
      }));
      plugin.onLoad({ filter: /^auth$/, namespace: "fixture" }, () => ({
        contents: "export const getPortalDevUsageOverrideFromCookies = () => null;",
      }));
    },
  }],
});
const { getPortalTicketsForUser, getPortalTicketForUser } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`
);

test("support preview reflects automatic archiving without updating tickets", async (t) => {
  const requests = [];
  const completedAt = "2020-01-01T00:00:00.000Z";
  const ticket = {
    id: "old-ticket", company_id: "client", status: "completed", completed_at: completedAt, updated_at: completedAt,
  };
  globalThis.portalPreviewFixture = createClient("https://fixture.example", "fixture-key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: async (url, init) => {
        requests.push({ url: new URL(url), method: init.method, body: init.body });
        return init.method === "PATCH" ? new Response(null, { status: 204 }) : Response.json([ticket]);
      },
    },
  });
  t.after(() => { delete globalThis.portalPreviewFixture; });

  const user = { id: "admin", companyId: "client", role: "client_admin" };
  assert.equal((await getPortalTicketsForUser(user, { readOnly: true })).length, 0);
  const previewed = await getPortalTicketForUser(user, ticket.id, { readOnly: true });
  assert.equal(previewed?.status, "archived");
  assert.equal(previewed?.updatedAt, completedAt);
  assert.deepEqual(requests.map(({ method }) => method), ["GET", "GET"]);
  assert.ok(requests.every(({ url }) => url.searchParams.get("company_id") === "eq.client"));

  const visited = await getPortalTicketForUser(user, ticket.id);
  assert.equal(visited?.status, "archived");
  const write = requests.at(-1);
  assert.equal(write.method, "PATCH");
  assert.equal(write.url.searchParams.get("id"), "in.(old-ticket)");
  assert.equal(JSON.parse(write.body).status, "archived");
});
