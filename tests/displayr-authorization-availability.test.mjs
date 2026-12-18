import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { NextRequest } from "next/server.js";

test("gateway callback separates provider outages from verified access denials", async (t) => {
  const bundle = await build({
    entryPoints: ["app/api/internal/displayr/authorize/route.ts"],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    plugins: [{
      name: "authorization-fixture",
      setup(plugin) {
        plugin.onResolve({ filter: /^next\/server$/ }, () => ({ path: import.meta.resolve("next/server.js"), external: true }));
        plugin.onResolve({ filter: /^@\/lib\/supabase\/server$/ }, () => ({ path: "database", namespace: "fixture" }));
        plugin.onResolve({ filter: /^\.\/displayr-(permission-store|enrollment)$/ }, ({ path }) => ({ path, namespace: "fixture" }));
        plugin.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
          contents: {
            database: "export const getServiceSupabase = () => globalThis.gatewayAuthorizationFixture;",
            "./displayr-permission-store": "export const managedDisplayrTarget = () => null;",
            "./displayr-enrollment": "export const getDisplayrEnrollment = () => ({ gateway: true, managed: false });",
          }[path],
        }));
      },
    }],
  });
  const { POST } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);
  const secret = "local-fixture-authorization-secret-only";
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "error", () => {});
  const previousEnabled = process.env.DISPLAYR_GATEWAY_ENABLED;
  const previousSecret = process.env.DISPLAYR_AUTHORIZATION_SECRET;
  const previousPrivate = process.env.DISPLAYR_GATEWAY_USE_PRIVATE_TEST_COPY;
  process.env.DISPLAYR_GATEWAY_ENABLED = "true";
  process.env.DISPLAYR_AUTHORIZATION_SECRET = secret;
  process.env.DISPLAYR_GATEWAY_USE_PRIVATE_TEST_COPY = "false";
  t.after(() => {
    delete globalThis.gatewayAuthorizationFixture;
    for (const [key, value] of Object.entries({
      DISPLAYR_GATEWAY_ENABLED: previousEnabled,
      DISPLAYR_AUTHORIZATION_SECRET: previousSecret,
      DISPLAYR_GATEWAY_USE_PRIVATE_TEST_COPY: previousPrivate,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const user = { id: "fixture-auth-user" };
  const claims = Buffer.from(JSON.stringify({ sub: user.id, session_id: "fixture-session", exp: Date.now() / 1000 + 300 }));
  const accessToken = `fixture.${claims.toString("base64url")}.fixture`;
  const dashboard = { user_id: "fixture-viewer", displayr_embed_url: "https://app.displayr.com/Dashboard?project_id=12345" };
  let authFailure = null;
  let databaseFailure = null;
  let hasEntitlement = true;
  let rpcCalls = 0;
  globalThis.gatewayAuthorizationFixture = {
    auth: {
      async getUser(token) {
        assert.equal(token, accessToken);
        return { data: { user: authFailure ? null : user }, error: authFailure };
      },
    },
    async rpc(name) {
      assert.equal(name, "portal_displayr_gateway_access");
      rpcCalls++;
      return { data: hasEntitlement ? dashboard : null, error: databaseFailure };
    },
  };
  const post = () => POST(new NextRequest("https://portal.example/api/internal/displayr/authorize", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Ecofocus-Gateway-Authorization": `Bearer ${secret}` },
    body: JSON.stringify({ callbackSecret: secret, accessToken, companyId: "fixture-company", dashboardSlug: "fixture-report" }),
  }));

  for (const [status, expected] of [[0, 503], [502, 503], [429, 429], [401, 403]]) {
    authFailure = { status };
    const response = await post();
    assert.equal(response.status, expected);
    assert.deepEqual(await response.json(), { error: "Gateway access unavailable" });
  }
  assert.equal(rpcCalls, 0);

  authFailure = null;
  databaseFailure = { code: "fixture-database-unavailable" };
  assert.equal((await post()).status, 503);
  databaseFailure = null;
  hasEntitlement = false;
  assert.equal((await post()).status, 403);
  hasEntitlement = true;
  const accepted = await post();
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).dashboardPath, "/Dashboard?project_id=12345");
});
