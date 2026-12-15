import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { NextRequest } from "next/server.js";
test("provisioning requires a private worker, current lease, eligibility and permissions bound to this viewer", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "provision-route-")),
    previous = process.env.DISPLAYR_PERMISSION_SYNC_SECRET;
  process.env.DISPLAYR_PERMISSION_SYNC_SECRET = "x".repeat(32);
  const f = (globalThis.__provisionRoute = {
    enabled: true,
    eligible: true,
    row: {
      email: "viewer@example.org",
      stage: "credentials_verified",
      user_id: "u",
      lease_id: "12345678-1234-1234-1234-123456789012",
      lease_until: "2099-01-01T00:00:00.000Z",
    },
    state: {
      revision: "r",
      status: "verified",
      checked_at: new Date().toISOString(),
      viewer_key: "wrong",
    },
    calls: [],
    retryPermitResult: { data: true },
    db: {
      from(table) {
        assert.equal(table, "portal_displayr_provisioning");
        const filters = [];
        const where = (predicate) => {
          filters.push(predicate);
          return q;
        };
        const q = {
          select: () => q,
          eq: (key, value) => where((row) => row[key] === value),
          gt: (key, value) => where((row) => row[key] > value),
          maybeSingle: async () => ({
            data:
              f.row && filters.every((match) => match(f.row)) ? f.row : null,
          }),
        };
        return q;
      },
      rpc: async (name, args) => {
        f.calls.push({ name, args });
        return name === "portal_displayr_provisioning_permit_invite_retry"
          ? f.retryPermitResult
          : { data: true };
      },
    },
  });
  try {
    await build({
      entryPoints: ["app/api/internal/displayr/provisioning/route.ts"],
      outfile: join(dir, "route.mjs"),
      bundle: true,
      platform: "node",
      format: "esm",
      plugins: [
        {
          name: "fixtures",
          setup(b) {
            b.onResolve({ filter: /^next\/server$/ }, () => ({
              path: import.meta
                .resolve("next/server.js")
                .replace("file://", ""),
              external: true,
            }));
            b.onResolve(
              {
                filter:
                  /^@\/lib\/(supabase\/server|portal\/(displayr-provisioning-store|displayr-permission-store|displayr-mailbox-reader))$/,
              },
              (a) => ({ path: a.path, namespace: "fixture" }),
            );
            b.onLoad({ filter: /.*/, namespace: "fixture" }, (a) => ({
              contents: a.path.includes("supabase")
                ? "export const getServiceSupabase=()=>globalThis.__provisionRoute.db;"
                : a.path.endsWith("displayr-provisioning-store")
                  ? 'export const provisioningEnabled=()=>globalThis.__provisionRoute.enabled;export const provisioningEligible=async()=>globalThis.__provisionRoute.eligible;export const ensureProvisioning=async()=>{};export const openProvisioningCredential=()=>{throw Error("Unexpected credential read")};'
                  : a.path.endsWith("displayr-permission-store")
                    ? 'export const getDisplayrPermissionPlan=async()=>({revision:"r",blocked:false});export const getDisplayrPermissionState=async()=>globalThis.__provisionRoute.state;'
                    : 'export const getProvisioningMailboxReader=async()=>{throw Error("Unexpected mailbox read")};',
            }));
          },
        },
      ],
    });
    const { POST } = await import(pathToFileURL(join(dir, "route.mjs")));
    const call = (
      body,
      headers = { Authorization: "Bearer " + "x".repeat(32) },
    ) =>
      POST(
        new NextRequest(
          "https://portal.example/api/internal/displayr/provisioning",
          { method: "POST", headers, body: JSON.stringify(body) },
        ),
      );
    const body = {
      operation: "transition",
      userId: "u",
      leaseId: "12345678-1234-1234-1234-123456789012",
      stage: "ready",
    };
    assert.equal((await call(body, {})).status, 401);
    assert.equal(
      (
        await call(body, {
          Authorization: "Bearer " + "x".repeat(32),
          Origin: "https://portal.example",
        })
      ).status,
      401,
    );
    f.enabled = false;
    assert.equal((await call(body)).status, 503);
    f.enabled = true;
    const saved = f.row;
    f.row = null;
    assert.equal((await call(body)).status, 409);
    f.row = saved;
    f.eligible = false;
    assert.equal((await call(body)).status, 409);
    f.eligible = true;
    assert.deepEqual(await (await call(body)).json(), { accepted: false });
    assert.equal(f.calls.length, 0);
    f.state.viewer_key = createHash("sha256").update(f.row.email).digest("hex");
    assert.deepEqual(await (await call(body)).json(), { accepted: true });
    assert.equal(f.calls.length, 1);
    await call({
      ...body,
      stage: "needs_attention",
      reason: "account_lookup_ambiguous:shape_1_2_1_0",
    });
    assert.equal(
      f.calls.at(-1).args.p_reason,
      "account_lookup_ambiguous:shape_1_2_1_0",
    );
    await call({
      ...body,
      stage: "needs_attention",
      reason: "account_lookup_ambiguous:private@example.org",
    });
    assert.equal(f.calls.at(-1).args.p_reason, null);
    f.calls.splice(1);
    f.state.revision = "old";
    assert.deepEqual(await (await call(body)).json(), { accepted: false });
    assert.equal(f.calls.length, 1);
    assert.equal(
      (
        await call({
          ...body,
          operation: "identity",
          displayrUserId: "not-an-id",
        })
      ).status,
      400,
    );
    f.eligible = false;
    assert.equal((await call({ ...body, operation: "release" })).status, 200);

    await t.test(
      "an eligible worker with a current lease receives the invitation retry RPC result",
      async () => {
        const retry = {
          operation: "permit",
          kind: "invite_retry",
          userId: body.userId,
          leaseId: body.leaseId,
        };
        f.calls.length = 0;
        f.row.stage = "invitation_pending";
        f.row.reason = "invitation_retry_requested";
        assert.equal((await call(retry, {})).status, 401);
        assert.equal(
          (
            await call(retry, {
              Authorization: "Bearer " + "x".repeat(32),
              Origin: "https://portal.example",
            })
          ).status,
          401,
        );
        assert.equal((await call(retry)).status, 409);
        f.eligible = true;
        assert.equal(
          (
            await call({
              ...retry,
              leaseId: "22345678-1234-1234-1234-123456789012",
            })
          ).status,
          409,
        );

        const liveLease = f.row.lease_until;
        f.row.lease_until = "2000-01-01T00:00:00.000Z";
        assert.equal((await call(retry)).status, 409);
        f.row.lease_until = liveLease;
        assert.deepEqual(f.calls, []);

        for (const [result, status, expected] of [
          [{ data: false }, 200, { accepted: false }],
          [{ data: true }, 200, { accepted: true }],
          [
            { error: { message: "private database details" } },
            503,
            { error: "Provisioning unavailable" },
          ],
        ]) {
          f.retryPermitResult = result;
          const response = await call(retry);
          assert.equal(response.status, status);
          assert.deepEqual(await response.json(), expected);
          assert.deepEqual(f.calls.splice(0), [
            {
              name: "portal_displayr_provisioning_permit_invite_retry",
              args: { p_user_id: retry.userId, p_lease_id: retry.leaseId },
            },
          ]);
        }
      },
    );
  } finally {
    if (previous === undefined)
      delete process.env.DISPLAYR_PERMISSION_SYNC_SECRET;
    else process.env.DISPLAYR_PERMISSION_SYNC_SECRET = previous;
    delete globalThis.__provisionRoute;
    await rm(dir, { recursive: true, force: true });
  }
});
