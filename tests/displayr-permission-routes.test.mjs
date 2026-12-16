import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { NextRequest } from "next/server.js";
test("worker handles workspace-enrolled viewers and reconciles revocation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "displayr-sync-route-"));
  const old = process.env.DISPLAYR_PERMISSION_SYNC_SECRET;
  process.env.DISPLAYR_PERMISSION_SYNC_SECRET = "x".repeat(32);
  const fixture = (globalThis.__permissionRoute = {
    revision: "b".repeat(64),
    writes: [],
    approved: true,
    lookupUnavailable: false,
    db: {
      from(table) {
        assert.equal(table, "portal_displayr_permission_sync");
        return { select: () => ({ order: () => ({ range: async () => ({
          data: [{ user_id: "u", next_attempt_at: new Date().toISOString() }],
        }) }) }) };
      },
      rpc(name, args) {
        if (name === "portal_displayr_enrolled_workspace_users") {
          const result = fixture.lookupUnavailable
            ? { error: { code: "fixture" } }
            : { data: fixture.approved ? [{ user_id: "u" }] : [] };
          return args.p_user_id === null
            ? { order: () => ({ range: async () => result }) }
            : result;
        }
        fixture.writes.push({ name, args });
        return { data: name === "portal_displayr_claim_permissions" ? "fixture-lease" : true };
      },
    },
  });
  try {
    await build({
      entryPoints: ["app/api/internal/displayr/permissions/route.ts"],
      outfile: join(dir, "route.mjs"),
      bundle: true,
      platform: "node",
      format: "esm",
      define: {
        "process.env.DISPLAYR_GATEWAY_ENABLED": '"true"',
        "process.env.DISPLAYR_PROVISIONING_ENABLED": '"true"',
        "process.env.DISPLAYR_PROVISIONING_USER_IDS": '""',
        "process.env.DISPLAYR_GATEWAY_MANAGED_USER_IDS": '""',
        "process.env.DISPLAYR_GATEWAY_PILOT_USER_IDS": '""',
      },
      plugins: [
        {
          name: "adapters",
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
                  /^@\/lib\/(supabase\/server|portal\/displayr-permission-store)$/,
              },
              (a) => ({ path: a.path, namespace: "fixture" }),
            );
            b.onLoad({ filter: /.*/, namespace: "fixture" }, (a) => ({
              contents: a.path.includes("supabase")
                ? "export const getServiceSupabase=()=>globalThis.__permissionRoute.db;"
                : "export const getDisplayrPermissionPlan=async()=>({revision:globalThis.__permissionRoute.revision,groupIds:['7'],blocked:false});",
            }));
          },
        },
      ],
    });
    const { POST } = await import(pathToFileURL(join(dir, "route.mjs")));
    const body = {
      operation: "complete",
      userId: "u",
      revision: "a".repeat(64),
      leaseId: "12345678-1234-1234-1234-123456789012",
      verified: true,
    };
    const req = (headers, input = body) =>
      new NextRequest(
        "https://portal.ecofocusresearch.com/api/internal/displayr/permissions",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify(input),
        },
      );
    assert.equal((await POST(req({}))).status, 401);
    assert.equal(
      (
        await POST(
          req({
            Authorization: "Bearer " + "x".repeat(32),
            Origin: "https://portal.ecofocusresearch.com",
          }),
        )
      ).status,
      401,
    );
    assert.equal(fixture.writes.length, 0);
    assert.equal(
      (await POST(req({ Authorization: "Bearer " + "x".repeat(32) }))).status,
      200,
    );
    assert.equal(fixture.writes[0].args.p_status, "pending");
    assert.equal(fixture.writes[0].args.p_reason, "assignments_changed");
    fixture.revision = body.revision;
    const authorization = { Authorization: "Bearer " + "x".repeat(32) };
    await POST(req(authorization));
    assert.equal(fixture.writes[1].args.p_status, "verified");

    const logs = t.mock.method(console, "warn", () => {});
    await POST(req(authorization, {
      ...body,
      verified: false,
      reason: "group_update_failed",
      stage: "group_submission",
      submissionDiagnostic: {
        exactPostObserved: false,
        saveCount: 1,
        blockedTransport: "xhr",
        responseStatus: "private body",
        email: "private@example.org",
      },
    }));
    assert.equal(fixture.writes.at(-1).args.p_reason, "group_update_failed:group_submission");
    assert.deepEqual(logs.mock.calls[0].arguments, [
      "[displayr-permissions] group submission diagnostic",
      { viewer: "0bfe935e70c3", exactPostObserved: false, blockedTransport: "xhr", saveCount: 1 },
    ]);

    const { job: active } = await (await POST(req(authorization, { operation: "claim" }))).json();
    assert.equal(active.userId, "u");
    assert.deepEqual(active.groupIds, ["7"]);
    assert.equal(active.revision, fixture.revision);

    fixture.approved = false;
    await POST(req(authorization));
    assert.equal(fixture.writes.at(-1).args.p_status, "pending");
    const { job: revoked } = await (await POST(req(authorization, { operation: "claim" }))).json();
    assert.deepEqual(revoked.groupIds, []);
    assert.notEqual(revoked.revision, active.revision);
    await POST(req(authorization, { ...body, revision: revoked.revision }));
    assert.equal(fixture.writes.at(-1).args.p_status, "verified");

    fixture.lookupUnavailable = true;
    const writes = fixture.writes.length;
    assert.equal((await POST(req(authorization, { operation: "claim" }))).status, 503);
    assert.equal(fixture.writes.length, writes);
  } finally {
    if (old === undefined) delete process.env.DISPLAYR_PERMISSION_SYNC_SECRET;
    else process.env.DISPLAYR_PERMISSION_SYNC_SECRET = old;
    delete globalThis.__permissionRoute;
    await rm(dir, { recursive: true, force: true });
  }
});

test("admin mapping changes require an actual admin session, same origin and restricted groups", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "displayr-admin-route-"));
  const fixture = (globalThis.__permissionAdmin = {
    access: null,
    saved: [],
    audits: [],
    sourceUrl: "https://app.displayr.com/Dashboard?project_id=123",
    plan: {
      revision: "b".repeat(64),
      blocked: false,
      groupIds: ["7"],
      assignments: [
        { companyId: "a", dashboardSlug: "other" },
        { companyId: "b", dashboardSlug: "report" },
      ],
    },
    retryRow: {
      user_id: "viewer",
      stage: "invitation_pending",
      reason: null,
      invite_attempted_at: new Date().toISOString(),
      activation_attempted_at: null,
      displayr_user_id: null,
      created_at: new Date().toISOString(),
    },
    recoveryRequests: [],
    recoveryAccepted: false,
    db: {
      async rpc(name, args) {
        if (name === "portal_displayr_enrolled_workspace_users") {
          return { data: args.p_user_id === "viewer" ? [{ user_id: "viewer" }] : [] };
        }
        assert.equal(name, "portal_displayr_resume_invitation");
        fixture.recoveryRequests.push(args);
        return { data: fixture.recoveryAccepted };
      },
      from(table) {
        if (table === "portal_displayr_provisioning") {
          const filters = [];
          let changes;
          const where = (predicate) => {
            filters.push(predicate);
            return query;
          };
          const query = {
            update(values) {
              changes = values;
              return query;
            },
            select: () => query,
            in: async (key, values) => ({
              data: values.includes(fixture.retryRow[key]) ? [{ ...fixture.retryRow }] : [],
            }),
            eq: (key, value) => where((row) => row[key] === value),
            is: (key, value) => where((row) => row[key] === value),
            not: (key, operator, value) =>
              where((row) => operator === "is" && row[key] !== value),
            gt: (key, value) => where((row) => row[key] > value),
            async maybeSingle() {
              if (!filters.every((match) => match(fixture.retryRow)))
                return { data: null };
              if (!changes) return { data: { ...fixture.retryRow } };
              Object.assign(fixture.retryRow, changes);
              return { data: { user_id: fixture.retryRow.user_id } };
            },
          };
          return query;
        }
        const q = {
          select() {
            return q;
          },
          eq() {
            return q;
          },
          then(resolve) {
            resolve({ data: table === "portal_users" ? [{ id: "viewer", name: "Viewer" }] : [] });
          },
          async maybeSingle() {
            return {
              data:
                table === "portal_users"
                  ? { status: "active", role: "client_member" }
                  : { displayr_embed_url: fixture.sourceUrl },
            };
          },
          async upsert(row) {
            fixture.saved.push(row);
            return {};
          },
        };
        return q;
      },
    },
  });
  try {
    await build({
      entryPoints: ["app/api/portal/admin/displayr/permissions/route.ts"],
      outfile: join(dir, "admin.mjs"),
      bundle: true,
      platform: "node",
      format: "esm",
      define: {
        "process.env.DISPLAYR_GATEWAY_ENABLED": '"true"',
        "process.env.DISPLAYR_PROVISIONING_ENABLED": '"true"',
        "process.env.DISPLAYR_PROVISIONING_USER_IDS": '""',
        "process.env.DISPLAYR_GATEWAY_MANAGED_USER_IDS": '""',
        "process.env.DISPLAYR_GATEWAY_PILOT_USER_IDS": '""',
      },
      plugins: [
        {
          name: "adapters",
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
                  /^(?:@\/lib\/(?:supabase\/server|portal\/(?:auth|admin-audit|displayr-permission-store))|\.\/displayr-permission-store)$/,
              },
              (a) => ({ path: a.path, namespace: "fixture" }),
            );
            b.onLoad({ filter: /.*/, namespace: "fixture" }, (a) => ({
              contents: a.path.includes("supabase")
                ? "export const getServiceSupabase=()=>globalThis.__permissionAdmin.db;"
                : a.path.endsWith("auth")
                  ? "export const getPortalAccessContext=async()=>globalThis.__permissionAdmin.access;"
                  : a.path.endsWith("admin-audit")
                    ? "export const logPortalAdminAuditEvent=async(event)=>globalThis.__permissionAdmin.audits.push(event);"
                    : "export const getDisplayrPermissionPlan=async()=>globalThis.__permissionAdmin.plan; export const getDisplayrPermissionState=async()=>null;",
            }));
          },
        },
      ],
    });
    const { GET, POST } = await import(pathToFileURL(join(dir, "admin.mjs")));
    const body = {
      companyId: "a",
      dashboardSlug: "report",
      projectId: "123",
      groupIds: ["7"],
      viewOnlyConfirmed: true,
    };
    const call = (
      input = body,
      origin = "https://portal.ecofocusresearch.com",
    ) =>
      POST(
        new NextRequest(
          "https://portal.ecofocusresearch.com/api/portal/admin/displayr/permissions",
          {
            method: "POST",
            headers: { origin, "Content-Type": "application/json" },
            body: JSON.stringify(input),
          },
        ),
      );
    assert.equal((await call()).status, 403);
    fixture.access = {
      session: { id: "s" },
      user: { id: "admin", role: "client_admin" },
      isPreviewMode: false,
    };
    assert.equal((await call()).status, 403);
    fixture.access.user.role = "support_admin";
    fixture.access.isPreviewMode = true;
    assert.equal((await call()).status, 403);
    fixture.access.isPreviewMode = false;
    assert.equal((await call(body, "https://attacker.example")).status, 403);
    assert.equal(
      (await call({ ...body, viewOnlyConfirmed: false })).status,
      400,
    );
    assert.equal((await call({ ...body, groupIds: ["2886364"] })).status, 400);
    assert.equal((await call({ ...body, projectId: "456" })).status, 400);
    fixture.sourceUrl = "";
    assert.equal((await call()).status, 409);
    fixture.sourceUrl = "https://app.displayr.com/Dashboard?project_id=123";
    assert.equal(
      (await call({ ...body, projectId: fixture.sourceUrl })).status,
      400,
    );
    assert.equal(fixture.saved.length, 0);
    assert.equal((await call()).status, 200);
    assert.equal(fixture.saved.length, 1);
    assert.equal(fixture.saved[0].verified_by, "admin");

    await t.test(
      "an invitation retry needs an exact eligible assignment and can only be requested once",
      async () => {
        const retry = {
          action: "retry_invitation",
          companyId: "a",
          dashboardSlug: "report",
          userId: "viewer",
        };
        assert.equal(
          (await call(retry, "https://attacker.example")).status,
          403,
        );
        fixture.access.user.role = "client_admin";
        assert.equal((await call(retry)).status, 403);
        fixture.access.user.role = "support_admin";
        fixture.access.isPreviewMode = true;
        assert.equal((await call(retry)).status, 403);
        fixture.access.isPreviewMode = false;
        assert.equal((await call({ ...retry, userId: "" })).status, 400);
        assert.equal((await call(retry)).status, 409);
        assert.equal(fixture.retryRow.reason, null);

        fixture.plan.assignments.push({
          companyId: "a",
          dashboardSlug: "report",
        });
        fixture.retryRow.invite_attempted_at = null;
        assert.equal((await call(retry)).status, 409);
        fixture.retryRow.invite_attempted_at = new Date().toISOString();
        const responses = await Promise.all([call(retry), call(retry)]);
        assert.deepEqual(
          responses.map((response) => response.status).sort(),
          [200, 409],
        );
        assert.equal(fixture.retryRow.reason, "invitation_retry_requested");
        const audit = fixture.audits.filter(
          (event) => event.action === "displayr_invitation_retry_requested",
        );
        assert.equal(audit.length, 1);
        assert.equal(audit[0].entityId, retry.userId);
        assert.equal(audit[0].companyId, retry.companyId);
        assert.deepEqual(audit[0].metadata, {
          dashboardSlug: retry.dashboardSlug,
        });
      },
    );

    await t.test("expired invitation recovery is scoped to the assigned viewer", async () => {
      const resume = {
        action: "resume_expired_invitation",
        companyId: "b",
        dashboardSlug: "report",
        userId: "viewer",
      };
      fixture.access.isPreviewMode = true;
      assert.equal((await call(resume)).status, 403);
      fixture.access.isPreviewMode = false;
      assert.equal((await call(resume, "https://attacker.example")).status, 403);
      assert.equal((await call({ ...resume, dashboardSlug: "other" })).status, 409);
      assert.equal((await call({ ...resume, userId: "other" })).status, 409);
      assert.deepEqual(fixture.recoveryRequests, []);

      assert.equal((await call(resume)).status, 409);
      fixture.recoveryAccepted = true;
      assert.equal((await call(resume)).status, 200);
      assert.deepEqual(fixture.recoveryRequests, [
        { p_user_id: "viewer" },
        { p_user_id: "viewer" },
      ]);
      const audit = fixture.audits.find((event) => event.action === "displayr_invitation_recovery_requested");
      assert.equal(audit.entityId, resume.userId);
      assert.equal(audit.companyId, resume.companyId);
    });

    await t.test("one traced retry preserves the previous attempts", async () => {
      const action = {
        action: "trace_invitation",
        companyId: "b",
        dashboardSlug: "report",
        userId: "viewer",
      };
      const recoveryTime = new Date().toISOString();
      const originalTime = fixture.retryRow.invite_attempted_at;
      Object.assign(fixture.retryRow, {
        reason: "invitation_retry_attempted",
        recovery_requested_at: recoveryTime,
        recovery_invite_attempted_at: null,
        lease_id: null,
        lease_until: null,
      });
      assert.equal((await call(action)).status, 409);
      fixture.retryRow.recovery_invite_attempted_at = recoveryTime;
      fixture.retryRow.lease_id = "busy";
      assert.equal((await call(action)).status, 409);
      fixture.retryRow.lease_id = null;
      fixture.retryRow.recovery_requested_at = "2000-01-01T00:00:00.000Z";
      assert.equal((await call(action)).status, 409);
      fixture.retryRow.recovery_requested_at = recoveryTime;
      assert.equal((await call({ ...action, dashboardSlug: "other" })).status, 409);

      const results = await Promise.all([call(action), call(action)]);
      assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
      assert.equal(fixture.retryRow.reason, "invitation_trace_requested");
      assert.equal(fixture.retryRow.invite_attempted_at, originalTime);
      assert.equal(fixture.retryRow.recovery_invite_attempted_at, recoveryTime);
      assert.equal(fixture.audits.filter((event) => event.action === "displayr_invitation_trace_requested").length, 1);
    });

    await t.test("a verified repair queues one scoped retry without exposing approval details", async () => {
      const action = {
        action: "retry_repaired_invitation",
        companyId: "b",
        dashboardSlug: "report",
        userId: "viewer",
      };
      const revision = fixture.plan.revision;
      const groupId = fixture.plan.groupIds[0];
      const verified = `invitation_repair_verified:${revision}:${groupId}`;
      const recoveryTime = new Date().toISOString();
      Object.assign(fixture.retryRow, {
        reason: verified,
        recovery_requested_at: recoveryTime,
        recovery_invite_attempted_at: recoveryTime,
        lease_id: null,
        lease_until: null,
      });
      async function status() {
        const response = await GET(new NextRequest(
          "https://portal.ecofocusresearch.com/api/portal/admin/displayr/permissions?companyId=b&dashboardSlug=report",
        ));
        assert.equal(response.status, 200);
        return (await response.json()).viewers[0].provisioning;
      }

      const initial = await status();
      assert.equal(initial.canRetryRepairedInvitation, true);
      assert.equal(initial.reason, "invitation_repair_verified");
      assert.equal((await call({ ...action, dashboardSlug: "other" })).status, 409);
      assert.equal((await call(action, "https://attacker.example")).status, 403);
      fixture.retryRow.lease_id = "busy";
      assert.equal((await call(action)).status, 409);
      fixture.retryRow.lease_id = null;
      fixture.retryRow.recovery_requested_at = "2000-01-01T00:00:00.000Z";
      assert.equal((await status()).canRetryRepairedInvitation, false);
      assert.equal((await call(action)).status, 409);
      fixture.retryRow.recovery_requested_at = recoveryTime;
      fixture.plan.revision = "c".repeat(64);
      assert.equal((await status()).canRetryRepairedInvitation, false);
      assert.equal((await call(action)).status, 409);
      fixture.plan.revision = revision;

      const originalTime = fixture.retryRow.invite_attempted_at;
      const results = await Promise.all([call(action), call(action)]);
      assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
      assert.equal(fixture.retryRow.reason, `invitation_repair_requested:${revision}:${groupId}`);
      assert.equal(fixture.retryRow.invite_attempted_at, originalTime);
      assert.equal(fixture.retryRow.recovery_requested_at, recoveryTime);
      assert.equal(fixture.retryRow.recovery_invite_attempted_at, recoveryTime);
      const requested = await status();
      assert.equal(requested.canRetryRepairedInvitation, false);
      assert.equal(requested.reason, "invitation_repair_requested");
      const events = fixture.audits.filter((event) => event.action === "displayr_repaired_invitation_retry_requested");
      assert.equal(events.length, 1);
      assert.equal(events[0].entityId, action.userId);
      assert.equal(events[0].companyId, action.companyId);
      assert.deepEqual(events[0].metadata, { dashboardSlug: action.dashboardSlug, revision, groupId });
    });
  } finally {
    delete globalThis.__permissionAdmin;
    await rm(dir, { recursive: true, force: true });
  }
});
