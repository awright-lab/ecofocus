import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { NextRequest } from "next/server.js";

test("workspace group operations require a worker and use only the configured provider", async () => {
  const dir = await mkdtemp(join(tmpdir(), "displayr-workspace-group-route-"));
  const keys = [
    "DISPLAYR_PERMISSION_SYNC_SECRET",
    "DISPLAYR_WORKSPACE_GROUPS_ENABLED",
    "DISPLAYR_SYNC_COMPANY_ID",
  ];
  const previousEnv = new Map(keys.map((key) => [key, process.env[key]]));
  const [secretKey, enabledKey, companyKey] = keys;
  const companyId = "984256";
  const workspaceId = "company-fixture";
  const leaseId = "12345678-1234-1234-1234-123456789012";
  const secret = "x".repeat(32);
  process.env[secretKey] = secret;
  process.env[enabledKey] = "true";
  process.env[companyKey] = companyId;
  const ownerMarker = "23456789-2345-2345-2345-234567890123";
  const row = {
    workspace_id: workspaceId,
    workspace_name: "Example Co",
    owner_marker: ownerMarker,
    reserved_name: null,
    create_attempted_at: null,
    lease_id: leaseId,
    credential_ciphertext: "cannot-be-returned",
  };
  const calls = [];
  let reservedReads = 0;
  const query = {
    select(column) { assert.equal(column, "reserved_name"); return query; },
    eq(...filter) { assert.deepEqual(filter, ["displayr_company_id", companyId]); return query; },
    neq(...filter) { assert.deepEqual(filter, ["workspace_id", workspaceId]); return query; },
    not(...filter) { assert.deepEqual(filter, ["reserved_name", "is", null]); return query; },
    order(column) { assert.equal(column, "workspace_id"); return query; },
    async range(start, end) {
      assert.deepEqual([start, end], [0, 499]);
      reservedReads++;
      return { data: [{ reserved_name: "Example Co v2" }] };
    },
  };
  const fixture = globalThis.__workspaceGroupRoute = {
    dbUses: 0,
    rpcError: false,
    db: {
      async rpc(name, args) {
        calls.push([name, args]);
        if (fixture.rpcError) return { error: { message: "private DB details" } };
        return { data: name === "portal_displayr_claim_workspace_group" ? [row] : true };
      },
      from(table) {
        assert.equal(table, "portal_displayr_workspace_groups");
        return query;
      },
    },
  };
  try {
    const file = join(dir, "route.mjs");
    await build({
      entryPoints: ["app/api/internal/displayr/workspace-groups/route.ts"],
      outfile: file,
      bundle: true,
      platform: "node",
      format: "esm",
      plugins: [{
        name: "fixture",
        setup(b) {
          b.onResolve({ filter: /^next\/server$/ }, () => ({
            path: import.meta.resolve("next/server.js").replace("file://", ""),
            external: true,
          }));
          b.onResolve({ filter: /^@\/lib\/supabase\/server$/ }, () => ({
            path: "supabase", namespace: "fixture",
          }));
          b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
            contents: "export const getServiceSupabase = () => { const f = globalThis.__workspaceGroupRoute; f.dbUses++; return f.db; };",
          }));
        },
      }],
    });
    const { POST } = await import(pathToFileURL(file));
    const auth = { Authorization: "Bearer " + secret };
    const call = (body, headers = auth) => POST(new NextRequest(
      "https://portal.example/api/internal/displayr/workspace-groups",
      { method: "POST", headers, body: JSON.stringify(body) },
    ));
    const claim = { operation: "claim", displayrCompanyId: "101" };
    for (const headers of [{}, { Authorization: "Bearer " + "y".repeat(32) }, { ...auth, Origin: "https://portal.example" }]) {
      assert.equal((await call(claim, headers)).status, 401);
    }
    process.env[enabledKey] = "false";
    assert.deepEqual(await (await call(claim)).json(), { job: null });
    assert.equal((await call({ operation: "permit", workspaceId, leaseId, groupName: "Example Co" })).status, 503);
    process.env[enabledKey] = "true";
    process.env[companyKey] = "invalid";
    assert.equal((await call(claim)).status, 503);
    process.env[companyKey] = companyId;
    assert.equal(fixture.dbUses, 0);

    const response = await call(claim);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await response.json(), {
      job: {
        workspaceId, workspaceName: row.workspace_name, displayrCompanyId: companyId,
        ownerMarker, reservedName: null, createAttempted: false, leaseId,
        reservedNames: ["Example Co v2"],
      },
    });
    row.reserved_name = "Example Co v3";
    row.create_attempted_at = "2026-01-01T00:00:00Z";
    const reconciliation = (await (await call(claim)).json()).job;
    assert.equal(reconciliation.createAttempted, true);
    assert.equal(reconciliation.reservedName, row.reserved_name);
    assert.deepEqual(reconciliation.reservedNames, []);
    assert.equal(reservedReads, 1);
    assert.deepEqual(calls.splice(0), Array.from({ length: 2 }, () => [
      "portal_displayr_claim_workspace_group", { p_displayr_company_id: companyId },
    ]));

    const scoped = { workspaceId, leaseId, displayrCompanyId: "101" };
    for (const input of [
      { operation: "permit", groupName: " padded" },
      { operation: "permit", groupName: "a\nb" },
      { operation: "permit", groupName: "n".repeat(201) },
      { operation: "finish", groupId: "0" },
      { operation: "finish", reason: "group_creation_timeout" },
      { operation: "finish", groupId: "12", reason: "group_form_unavailable" },
      { operation: "release", leaseId: "bad" },
    ]) {
      assert.equal((await call({ ...scoped, ...input })).status, 400);
    }
    assert.deepEqual(calls, []);
    const args = { p_workspace_id: workspaceId, p_lease_id: leaseId, p_displayr_company_id: companyId };
    const operations = [
      [{ operation: "permit", groupName: "Example Co v3" }, "permit", { p_group_name: "Example Co v3" }],
      [{ operation: "finish", groupId: "12" }, "finish", { p_group_id: "12", p_reason: null }],
      [{ operation: "finish", reason: "group_form_unavailable" }, "finish", { p_group_id: null, p_reason: "group_form_unavailable" }],
      [{ operation: "release" }, "release", {}],
    ];
    for (const [input, action, extra] of operations) {
      assert.deepEqual(await (await call({ ...scoped, ...input })).json(), { accepted: true });
      assert.deepEqual(calls.splice(0), [[`portal_displayr_${action}_workspace_group`, { ...args, ...extra }]]);
    }
    fixture.rpcError = true;
    const error = await call({ ...scoped, operation: "release" });
    assert.equal(error.status, 503);
    assert.deepEqual(await error.json(), { error: "Workspace group provisioning is unavailable." });
  } finally {
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    delete globalThis.__workspaceGroupRoute;
    await rm(dir, { recursive: true, force: true });
  }
});
