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
    workspaceUserIds: new Set(["u"]),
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
    plan: { revision: "r", blocked: false, groupIds: ["2981029"] },
    calls: [],
    retryPermitResult: { data: true },
    traceUpdates: [],
    beforeTraceUpdate: null,
    fixtureCredential: null,
    db: {
      from(table) {
        if (table === "portal_users") {
          const q = {
            select: () => q,
            eq: () => q,
            neq: () => q,
            order: () => q,
            range: async () => ({ data: [{ id: f.row.user_id }] }),
          };
          return q;
        }
        assert.equal(table, "portal_displayr_provisioning");
        const filters = [];
        let updates;
        const where = (predicate) => {
          filters.push(predicate);
          return q;
        };
        const q = {
          select: () => q,
          update(values) {
            updates = values;
            return q;
          },
          eq: (key, value) => where((row) => row[key] === value),
          gt: (key, value) => where((row) => row[key] > value),
          is: (key, value) => where((row) => row[key] === value),
          not: (key, operator, value) =>
            where((row) => operator === "is" && row[key] !== value),
          async maybeSingle() {
            if (updates) f.beforeTraceUpdate?.();
            if (!f.row || !filters.every((match) => match(f.row))) {
              return { data: null };
            }
            if (updates) {
              Object.assign(f.row, updates);
              f.traceUpdates.push(updates);
            }
            return { data: { ...f.row } };
          },
          single: () => q.maybeSingle(),
        };
        return q;
      },
      rpc: async (name, args) => {
        f.calls.push({ name, args });
        if (name === "portal_displayr_claim_provisioning") {
          return { data: f.row.lease_id };
        }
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
                  /^@\/lib\/(supabase\/server|portal\/(displayr-enrollment|displayr-provisioning-store|displayr-permission-store|displayr-mailbox-reader))$/,
              },
              (a) => ({ path: a.path, namespace: "fixture" }),
            );
            b.onLoad({ filter: /.*/, namespace: "fixture" }, (a) => ({
              contents: a.path.includes("supabase")
                ? "export const getServiceSupabase=()=>globalThis.__provisionRoute.db;"
                : a.path.endsWith("displayr-enrollment")
                  ? "export const getDisplayrWorkspaceEnrollmentIds=async()=>globalThis.__provisionRoute.workspaceUserIds;"
                  : a.path.endsWith("displayr-provisioning-store")
                    ? 'export const provisioningEnabled=()=>globalThis.__provisionRoute.enabled;export const provisioningEligible=async(id,scope,workspaceIds)=>{const f=globalThis.__provisionRoute;if(workspaceIds!==undefined&&workspaceIds!==f.workspaceUserIds)throw Error("Unexpected workspace enrollment");return f.eligible};export const ensureProvisioning=async()=>{};export const openProvisioningCredential=()=>{const fixture=globalThis.__provisionRoute;if(!fixture.fixtureCredential)throw Error("Unexpected credential read");return fixture.fixtureCredential};'
                  : a.path.endsWith("displayr-permission-store")
                    ? 'export const getDisplayrPermissionPlan=async()=>globalThis.__provisionRoute.plan;export const getDisplayrPermissionState=async()=>globalThis.__provisionRoute.state;'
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
    await t.test(
      "a traced retry is claimable and admitted through its own one-use compare-and-set",
      async () => {
        const retry = {
          operation: "permit",
          kind: "invite_retry",
          userId: body.userId,
          leaseId: body.leaseId,
        };
        const timestamps = {
          created_at: "2000-01-01T00:00:00.000Z",
          invite_attempted_at: "2000-01-01T01:00:00.000Z",
          recovery_requested_at: new Date(Date.now() - 60_000).toISOString(),
          recovery_invite_attempted_at: new Date().toISOString(),
        };
        Object.assign(f.row, timestamps, {
          stage: "invitation_pending",
          reason: "invitation_trace_requested",
          activation_attempted_at: null,
          displayr_user_id: null,
        });
        f.fixtureCredential = { email: f.row.email, password: "fixture-only" };
        const claim = { operation: "claim", existingUserIds: [] };
        const { job } = await (await call(claim)).json();
        assert.equal(job.invitationRetryRequested, true);
        assert.equal(job.inspectInvitationForm, false);
        assert.equal(job.createdAt, timestamps.created_at);
        f.calls.length = 0;
        f.retryPermitResult = { data: false };

        for (const [field, blockedValue] of [
          ["stage", "activation_pending"],
          ["invite_attempted_at", null],
          ["recovery_requested_at", timestamps.created_at],
          ["recovery_invite_attempted_at", null],
          ["activation_attempted_at", timestamps.recovery_invite_attempted_at],
          ["displayr_user_id", "42"],
        ]) {
          const saved = f.row[field];
          f.row[field] = blockedValue;
          assert.deepEqual(await (await call(retry)).json(), {
            accepted: false,
          });
          f.row[field] = saved;
        }
        const liveLease = f.row.lease_until;
        f.beforeTraceUpdate = () => {
          f.row.lease_until = timestamps.created_at;
        };
        assert.deepEqual(await (await call(retry)).json(), { accepted: false });
        f.row.lease_until = liveLease;
        f.beforeTraceUpdate = null;
        assert.deepEqual(f.traceUpdates, []);
        assert.deepEqual(f.calls, []);

        const responses = await Promise.all([call(retry), call(retry)]);
        const results = await Promise.all(
          responses.map((response) => response.json()),
        );
        assert.deepEqual(results.map(({ accepted }) => accepted).sort(), [
          false,
          true,
        ]);
        assert.equal(f.traceUpdates.length, 1);
        assert.equal(f.row.reason, "invitation_trace_attempted");
        for (const [key, value] of Object.entries(timestamps)) {
          assert.equal(f.row[key], value);
        }
        const spent = await (await call(claim)).json();
        assert.equal(spent.job.invitationRetryRequested, false);
        assert.equal(spent.job.inspectInvitationForm, true);
        assert.equal(spent.job.invitationInspectionGroupId, "2981029");

        f.row.stage = "activation_pending";
        const activation = await (await call(claim)).json();
        assert.equal(activation.job.inspectInvitationForm, false);
      },
    );
    await t.test("automatic enrollment can retry an absent invitation once with a verified viewing group", async (inspectionTest) => {
      const logger = inspectionTest.mock.method(console, "info", () => {});
      const claim = { operation: "claim", existingUserIds: [] };
      const revision = "c".repeat(64);
      const [groupId] = f.plan.groupIds;
      f.plan.revision = revision;
      Object.assign(f.row, {
        stage: "invitation_pending",
        reason: null,
        created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
        invite_attempted_at: new Date().toISOString(),
        recovery_requested_at: null,
        recovery_invite_attempted_at: null,
        activation_attempted_at: null,
        displayr_user_id: null,
      });
      assert.equal((await (await call(claim)).json()).job.inspectInvitationForm, false);
      f.row.invite_attempted_at = new Date(Date.now() - 6 * 60_000).toISOString();
      const { job } = await (await call(claim)).json();
      assert.equal(job.inspectInvitationForm, true);
      assert.equal(job.invitationRetryRequested, false);
      assert.equal(job.invitationInspectionGroupId, groupId);

      const inspection = {
        operation: "invitation_inspection",
        userId: body.userId,
        leaseId: body.leaseId,
        report: { stage: "directory", directoryStatus: "invited", email: "private@example.org" },
      };
      assert.deepEqual(await (await call(inspection)).json(), { accepted: true });
      assert.deepEqual(logger.mock.calls[0].arguments, [
        "[displayr-provisioning] invitation delivery inspection", { mailbox: "no_candidate", directory: "invited" },
      ]);
      assert.equal(f.row.reason, null);
      f.workspaceUserIds.delete(body.userId);
      assert.equal((await call(inspection)).status, 409);
      f.workspaceUserIds.add(body.userId);

      const grouped = {
        ...inspection,
        variant: "verified_group",
        groupId,
        revision,
        report: {
          stage: "captured", directoryStatus: "absent", ajaxReady: true, transport: "xhr", xhr: true,
          bodyParsed: true, companyMatches: true, emailMatches: true, namePresent: true, userTypePresent: true,
          duplicatesSafe: true, selectedGroupMatches: true, groupCount: 1,
        },
      };
      const permit = { operation: "permit", userId: body.userId, leaseId: body.leaseId, kind: "invite_repair", groupId, revision };
      const accepted = async (input) => (await (await call(input)).json()).accepted;
      assert.equal(await accepted(permit), false);
      assert.equal(await accepted({ ...grouped, revision: "d".repeat(64) }), true);
      assert.equal(await accepted({ ...grouped, report: { ...grouped.report, directoryStatus: "invited" } }), true);
      assert.equal(f.row.recovery_requested_at, null);
      assert.equal(await accepted(grouped), true);
      assert.deepEqual((await (await call(claim)).json()).job.invitationRepair, { groupId, revision });
      assert.ok(f.row.recovery_requested_at);
      assert.equal(f.row.recovery_invite_attempted_at, null);
      f.workspaceUserIds.delete(body.userId);
      assert.equal(await accepted(permit), false);
      f.workspaceUserIds.add(body.userId);
      assert.deepEqual((await Promise.all([accepted(permit), accepted(permit)])).sort(), [false, true]);
      assert.ok(f.row.recovery_invite_attempted_at);
      assert.equal(await accepted(permit), false);
      f.row.stage = "activation_pending";
      f.traceUpdates.length = 0;
    });
    await t.test("invitation inspection logs only allowlisted data for the active trace lease", async (inspectionTest) => {
      const logger = inspectionTest.mock.method(console, "info", () => {});
      const approved = {
        stage: "captured",
        directoryStatus: "absent",
        encoding: "form",
        bodyParsed: true,
        emailMatches: false,
        groupCount: 0,
        initialGroupCount: 1000,
      };
      const inspection = {
        operation: "invitation_inspection",
        userId: body.userId,
        leaseId: body.leaseId,
        report: {
          ...approved,
          email: "private@example.org",
          csrf: "private-token",
          payload: { name: "private-name" },
        },
      };
      assert.equal((await call(inspection, {})).status, 401);
      assert.equal((await call(inspection)).status, 409);
      f.row.stage = "invitation_pending";
      f.row.reason = "invitation_trace_requested";
      assert.equal((await call(inspection)).status, 409);
      f.row.reason = "invitation_trace_attempted";
      assert.equal((await call({
        ...inspection,
        leaseId: "22345678-1234-1234-1234-123456789012",
      })).status, 409);
      f.eligible = false;
      assert.equal((await call(inspection)).status, 409);
      f.eligible = true;

      for (const report of [
        null,
        [],
        {},
        { stage: "private-stage" },
        { ...approved, encoding: "private-encoding" },
        { ...approved, bodyParsed: "true" },
        { ...approved, groupCount: 1001 },
      ]) {
        assert.equal((await call({ ...inspection, report })).status, 400);
      }
      const originalRow = { ...f.row };
      const originalCalls = f.calls.length;
      const originalUpdates = f.traceUpdates.length;
      assert.deepEqual(await (await call(inspection)).json(), { accepted: true });
      assert.deepEqual(logger.mock.calls.map((entry) => entry.arguments), [
        ["[displayr-provisioning] invitation form inspection " + JSON.stringify(approved)],
      ]);
      assert.deepEqual(f.row, originalRow);
      assert.equal(f.calls.length, originalCalls);
      assert.equal(f.traceUpdates.length, originalUpdates);
    });

    await t.test("only a verified current group dry run can precede a one-use repaired invite permit", async (repairTest) => {
      repairTest.mock.method(console, "info", () => {});
      const revision = "a".repeat(64);
      const groupId = "2981029";
      const timestamps = {
        created_at: "2000-01-01T00:00:00.000Z",
        invite_attempted_at: "2000-01-01T01:00:00.000Z",
        recovery_requested_at: new Date(Date.now() - 60_000).toISOString(),
        recovery_invite_attempted_at: new Date().toISOString(),
      };
      f.plan.revision = revision;
      Object.assign(f.row, timestamps, {
        stage: "invitation_pending",
        reason: "invitation_trace_attempted",
        activation_attempted_at: null,
        displayr_user_id: null,
      });
      const claim = { operation: "claim", existingUserIds: [] };
      const { job } = await (await call(claim)).json();
      assert.equal(job.inspectInvitationForm, true);
      assert.equal(job.invitationInspectionGroupId, groupId);
      assert.equal(job.invitationInspectionRevision, revision);
      assert.equal(job.invitationRepair, undefined);

      const scope = { userId: body.userId, leaseId: body.leaseId, groupId, revision };
      const report = {
        stage: "captured",
        directoryStatus: "absent",
        ajaxReady: true,
        transport: "xhr",
        xhr: true,
        bodyParsed: true,
        companyMatches: true,
        emailMatches: true,
        namePresent: true,
        userTypePresent: true,
        duplicatesSafe: true,
        selectedGroupMatches: true,
        groupFieldPresent: true,
        groupCount: 1,
      };
      const inspection = { ...scope, operation: "invitation_inspection", variant: "verified_group", report };
      const permit = { ...scope, operation: "permit", kind: "invite_repair" };
      const verified = `invitation_repair_verified:${revision}:${groupId}`;
      const requested = `invitation_repair_requested:${revision}:${groupId}`;
      const attempted = `invitation_repair_attempted:${revision}:${groupId}`;
      const initialUpdates = f.traceUpdates.length;
      f.calls.length = 0;
      const outcome = async (input) => (await call(input)).json();
      assert.deepEqual(await outcome(permit), { accepted: false });
      for (const input of [
        { ...inspection, variant: "empty_group" },
        { ...inspection, groupId: "7" },
        { ...inspection, revision: "b".repeat(64) },
        { ...inspection, report: { ...report, directoryStatus: "invited" } },
        { ...inspection, report: { ...report, transport: "document" } },
        { ...inspection, report: { ...report, duplicatesSafe: false } },
        { ...inspection, report: { ...report, selectedGroupMatches: false } },
        { ...inspection, report: { ...report, groupCount: 2 } },
      ]) {
        assert.deepEqual(await outcome(input), { accepted: true });
        assert.equal(f.row.reason, "invitation_trace_attempted");
      }
      const liveLease = f.row.lease_until;
      f.beforeTraceUpdate = () => { f.row.lease_until = timestamps.created_at; };
      assert.deepEqual(await outcome(inspection), { accepted: true });
      f.beforeTraceUpdate = null;
      f.row.lease_until = liveLease;
      assert.equal(f.traceUpdates.length, initialUpdates);
      assert.deepEqual(f.calls, []);

      assert.deepEqual(await outcome(inspection), { accepted: true });
      assert.equal(f.row.reason, verified);
      assert.deepEqual(await outcome(permit), { accepted: false });
      assert.equal(f.traceUpdates.length, initialUpdates + 1);

      // The support admin route performs this separate request transition.
      f.row.reason = requested;
      const pending = await outcome(claim);
      assert.deepEqual(pending.job.invitationRepair, { groupId, revision });
      assert.equal(pending.job.invitationRetryRequested, true);
      f.calls.length = 0;
      assert.deepEqual(await outcome({ ...permit, groupId: "7" }), { accepted: false });
      assert.deepEqual(await outcome({ ...permit, revision: "b".repeat(64) }), { accepted: false });
      f.plan.groupIds = [groupId, "7"];
      assert.equal((await outcome(claim)).job.invitationRepair, undefined);
      assert.deepEqual(await outcome(permit), { accepted: false });
      f.plan.groupIds = [groupId];
      f.row.recovery_requested_at = timestamps.created_at;
      assert.deepEqual(await outcome(permit), { accepted: false });
      f.row.recovery_requested_at = timestamps.recovery_requested_at;
      f.beforeTraceUpdate = () => { f.row.lease_until = timestamps.created_at; };
      assert.deepEqual(await outcome(permit), { accepted: false });
      f.beforeTraceUpdate = null;
      f.row.lease_until = liveLease;
      assert.equal(f.row.reason, requested);
      assert.equal(f.traceUpdates.length, initialUpdates + 1);

      const results = await Promise.all([outcome(permit), outcome(permit)]);
      assert.deepEqual(results.map(({ accepted }) => accepted).sort(), [false, true]);
      assert.deepEqual(await outcome(permit), { accepted: false });
      assert.equal(f.row.reason, attempted);
      assert.deepEqual(f.calls.map(({ name }) => name), ["portal_displayr_claim_provisioning"]);
      assert.deepEqual(f.traceUpdates.slice(initialUpdates).map((update) => Object.keys(update)), [
        ["reason", "updated_at"],
        ["reason", "updated_at"],
      ]);
      for (const [key, value] of Object.entries(timestamps)) assert.equal(f.row[key], value);
    });
  } finally {
    if (previous === undefined)
      delete process.env.DISPLAYR_PERMISSION_SYNC_SECRET;
    else process.env.DISPLAYR_PERMISSION_SYNC_SECRET = previous;
    delete globalThis.__provisionRoute;
    await rm(dir, { recursive: true, force: true });
  }
});
