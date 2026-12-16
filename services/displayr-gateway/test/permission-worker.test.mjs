import { test } from "node:test";
import assert from "node:assert/strict";
import {
  synchronizePermissions,
  createPermissionWorker,
} from "../permission-worker.mjs";
test("synchronizer verifies exact readback including removals; missing viewers never succeed", async () => {
  const viewers = new Map([
    ["u", { email: "viewer@example.org", password: "private" }],
  ]);
  let sent;
  const deps = {
    viewers,
    updateGroups: async (job) => {
      sent = job;
      return job.groupIds;
    },
  };
  assert.deepEqual(
    await synchronizePermissions(
      { userId: "u", groupIds: [], blocked: false },
      deps,
    ),
    { verified: true },
  );
  assert.deepEqual(sent, { email: "viewer@example.org", groupIds: [] });
  assert.equal(
    (await synchronizePermissions({ userId: "missing" }, deps)).reason,
    "viewer_missing",
  );
  assert.equal(
    (await synchronizePermissions({ userId: "u" }, { viewers })).reason,
    "administrator_unavailable",
  );
  assert.equal(
    (
      await synchronizePermissions(
        { userId: "u", groupIds: ["1"] },
        { viewers, updateGroups: async () => ["1", "2"] },
      )
    ).reason,
    "group_readback_failed",
  );
  assert.equal(
    (
      await synchronizePermissions(
        { userId: "u", groupIds: [], blocked: true },
        deps,
      )
    ).reason,
    "mapping_required",
  );
});
test("worker excludes passwords from requests and completes using its lease", async () => {
  const calls = [];
  const job = {
    userId: "u",
    revision: "a".repeat(64),
    leaseId: "12345678-1234-1234-1234-123456789012",
    groupIds: ["1"],
    blocked: false,
  };
  const worker = createPermissionWorker({
    endpoint: "https://portal.example.org/api/internal/displayr/permissions",
    secret: "x".repeat(32),
    viewers: new Map([
      ["u", { email: "viewer@example.org", password: "do-not-send" }],
    ]),
    updateGroups: async () => ["1"],
    send: async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      return Response.json(
        body.operation === "claim" ? { job } : { accepted: true },
      );
    },
  });
  await worker.tick();
  assert.equal(calls[1].verified, true);
  assert.equal(calls[1].leaseId, job.leaseId);
  assert(!JSON.stringify(calls).includes("do-not-send"));
});

test("failure diagnostics expose only known stages, never raw errors", async () => {
  const viewers = new Map([
    ["u", { email: "viewer@example.org", password: "private" }],
  ]);
  for (const stage of ["edit_form", "private-password-value"]) {
    const result = await synchronizePermissions(
      { userId: "u", groupIds: [] },
      {
        viewers,
        updateGroups: async () => {
          const error = new Error("private-password-value");
          error.permissionStage = stage;
          throw error;
        },
      },
    );
    assert.equal(result.reason, "group_update_failed");
    assert.equal(result.stage, stage === "edit_form" ? "edit_form" : undefined);
    assert(!JSON.stringify(result).includes("private-password-value"));
  }
});

test("worker completion forwards only the bounded submission diagnostic fields", async () => {
  const viewers = new Map([["u", { email: "viewer@example.org", password: "private" }]]);
  const diagnostic = {
    exactPostObserved: true,
    otherEditPostBlocked: false,
    bootstrapBlocked: true,
    saveCount: 1,
    saveDisabled: false,
    transport: "xhr",
    responseStatus: 400,
  };
  const result = await synchronizePermissions({ userId: "u", groupIds: [] }, {
    viewers,
    updateGroups: async () => {
      const error = new Error("private exception");
      error.permissionStage = "group_submission";
      error.submissionDiagnostic = { ...diagnostic, blockedTransport: "private URL", raw: "private response" };
      throw error;
    },
  });
  assert.deepEqual(result, {
    verified: false,
    reason: "group_update_failed",
    stage: "group_submission",
    submissionDiagnostic: diagnostic,
  });
});

test("explicit identity mapping reaches updater without replacing email verification", async () => {
  let actual;
  const result = await synchronizePermissions(
    { userId: "u", groupIds: ["8"] },
    {
      viewers: new Map([
        ["u", { email: "viewer@example.org", password: "private" }],
      ]),
      viewerIds: { u: "1098646" },
      updateGroups: async (job) => {
        actual = job;
        return ["8"];
      },
    },
  );
  assert.deepEqual(result, { verified: true });
  assert.deepEqual(actual, {
    email: "viewer@example.org",
    displayrUserId: "1098646",
    groupIds: ["8"],
  });
});
