import { test } from "node:test";
import assert from "node:assert/strict";
import { createProvisioningWorker } from "../provisioning-worker.mjs";
test("complete worker flow persists identity, loads dynamic credentials, synchronizes and marks ready without restarting", async () => {
  const credential = {
      email: "new@example.org",
      password: "generated-password",
    },
    job = {
      userId: "new",
      fullName: "Test",
      leaseId: "lease",
      createdAt: "2026-09-29",
      stage: "queued",
      credential,
    };
  const viewers = new Map([
      [
        "legacy",
        { email: "legacy@example.org", password: "existing-password" },
      ],
    ]),
    viewerIds = {},
    permits = new Set(),
    calls = [];
  let invited = false,
    active = false,
    verified = false,
    claimed = false,
    formAvailable = false,
    formInspected = false;
  const request = async (_url, init) => {
    const b = JSON.parse(init.body);
    calls.push(b);
    assert(!JSON.stringify(b).includes(credential.password));
    if (b.operation === "credentials")
      return Response.json({
        records: ["credentials_verified", "ready"].includes(job.stage)
          ? [{ userId: "new", ...credential, displayrUserId: "123" }]
          : [],
      });
    if (b.operation === "claim") {
      assert.deepEqual(b.existingUserIds, ["legacy"]);
      if (claimed || job.stage === "ready") return Response.json({ job: null });
      claimed = true;
      return Response.json({ job });
    }
    if (b.operation === "eligible") return Response.json({ eligible: true });
    if (b.operation === "permit") {
      const accepted = !permits.has(b.kind);
      permits.add(b.kind);
      return Response.json({ accepted });
    }
    if (b.operation === "transition") {
      if (b.stage === "ready" && !verified)
        return Response.json({ accepted: false });
      job.stage = b.stage;
      return Response.json({ accepted: true });
    }
    if (b.operation === "identity") {
      assert.equal(b.displayrUserId, "123");
      return Response.json({ accepted: true });
    }
    if (b.operation === "invitation")
      return Response.json({ status: "verified", link: "private-url" });
    if (b.operation === "release") {
      claimed = false;
      return Response.json({ accepted: true });
    }
    throw Error("Unexpected operation");
  };
  const worker = createProvisioningWorker({
    endpoint: "https://portal.example/api/internal/displayr/provisioning",
    secret: "x".repeat(32),
    viewers,
    viewerIds,
    broker: { invalidate: () => {} },
    companyId: "984256",
    send: request,
    browser: {
      inspect: async () => ({
        status: active ? "active" : invited ? "invited" : "absent",
        displayrUserId: "123",
      }),
      invite: async (viewer, authorizeSubmit) => {
        if (!formAvailable) throw Error("Fixture form unavailable");
        assert.deepEqual(viewer, { ...credential, fullName: job.fullName });
        assert.equal(job.stage, "queued");
        assert(!permits.has("invite"));
        assert.equal(await authorizeSubmit(), true);
        assert.equal(job.stage, "invitation_pending");
        assert(permits.has("invite"));
        assert(!invited);
        invited = true;
      },
      inspectInvitationSubmission: async () => {
        formInspected = true;
      },
    },
    activate: async () => {
      active = true;
    },
    authenticateViewer: async (c) => {
      assert(active);
      assert.equal(c.password, credential.password);
    },
    synchronize: async () => {
      assert.equal(viewers.get("new").password, credential.password);
      assert.equal(viewerIds.new, "123");
      verified = true;
    },
  });
  await worker.tick();
  assert.equal(job.stage, "queued");
  assert(
    !calls.some(
      (c) => c.operation === "transition" || c.operation === "permit",
    ),
  );
  assert.equal(claimed, false);
  formAvailable = true;
  await worker.tick();
  assert.equal(job.stage, "invitation_pending");
  assert(invited);
  job.inspectInvitationForm = true;
  await worker.tick();
  assert.equal(job.stage, "ready");
  assert(verified);
  assert.equal(formInspected, false);
  assert(viewers.has("legacy"));
  assert.equal(
    calls.filter((c) => c.operation === "permit" && c.kind === "invite").length,
    1,
  );
});
test("a repaired invitation uses the original viewer and the one-use group permit", async () => {
  const credential = { email: "fixture@example.org", password: "fixture-password" };
  const invitationRepair = { groupId: "2981029", revision: "a".repeat(64) };
  const job = {
    userId: "fixture-viewer",
    leaseId: "fixture-lease",
    fullName: "Fixture Viewer",
    stage: "invitation_pending",
    invitationAttempted: true,
    invitationRetryRequested: true,
    invitationRepair,
    credential,
  };
  const events = [];
  const worker = createProvisioningWorker({
    endpoint: "https://portal.example/api/internal/displayr/provisioning",
    secret: "x".repeat(32),
    companyId: "984256",
    send: async (_url, { body }) => {
      const request = JSON.parse(body);
      events.push(request.operation);
      switch (request.operation) {
        case "credentials": return Response.json({ records: [] });
        case "claim": return Response.json({ job });
        case "eligible": return Response.json({ eligible: true });
        case "invitation": return Response.json({ status: "none" });
        case "permit":
          assert.deepEqual(request, {
            operation: "permit", userId: job.userId, leaseId: job.leaseId,
            kind: "invite_repair", ...invitationRepair,
          });
          return Response.json({ accepted: true });
        case "release": return Response.json({ accepted: true });
        default: assert.fail(`Unexpected operation: ${request.operation}`);
      }
    },
    browser: {
      inspect: async () => ({ status: "absent" }),
      invite: async (details, authorizeSubmission) => {
        assert.deepEqual(details, { ...credential, fullName: job.fullName, approvedGroupId: invitationRepair.groupId });
        assert.equal(await authorizeSubmission(), true);
        events.push("submitted");
      },
    },
    viewers: new Map(),
    viewerIds: {},
    broker: { invalidate: () => {} },
  });

  await worker.tick();
  assert.ok(events.indexOf("invitation") < events.indexOf("permit"));
  assert.ok(events.indexOf("permit") < events.indexOf("submitted"));
  assert.equal(events.filter((event) => event === "permit").length, 1);
});
test("a spent traced invitation is inspected once and its report is retried with the current lease", async (t) => {
  const info = t.mock.method(console, "info", () => {});
  const warn = t.mock.method(console, "warn", () => {});
  const events = [];
  const collectedRequests = [];
  const leaseIds = [
    "fixture-lease-first",
    "fixture-lease-second",
    "fixture-lease-third",
  ];
  let claimCount = 0;
  const job = {
    userId: "fixture-viewer",
    fullName: "Fixture Viewer",
    createdAt: "2026-09-29",
    stage: "invitation_pending",
    invitationAttempted: true,
    invitationRetryRequested: false,
    inspectInvitationForm: true,
    credential: { email: "fixture@example.org", password: "fixture-password" },
  };
  const diagnostic = {
    stage: "captured",
    directoryStatus: "absent",
    encoding: "form",
    bodyParsed: true,
    companyMatches: true,
    emailMatches: true,
    namePresent: true,
    userTypePresent: false,
    groupFieldPresent: false,
    groupCount: 0,
    groupRequired: false,
    initialGroupCount: 1,
    csrfFieldPresent: true,
    csrfHeaderPresent: false,
    csrfCookiePresent: false,
    xhr: true,
  };
  const worker = createProvisioningWorker({
    endpoint: "https://portal.example/api/internal/displayr/provisioning",
    secret: "x".repeat(32),
    viewers: new Map(),
    viewerIds: {},
    broker: { invalidate: () => {} },
    companyId: "984256",
    send: async (_url, { body }) => {
      const request = JSON.parse(body);
      const { operation } = request;
      events.push(operation);
      switch (operation) {
        case "credentials":
          return Response.json({ records: [] });
        case "claim":
          return Response.json({
            job: { ...job, leaseId: leaseIds[claimCount++] },
          });
        case "eligible":
          return Response.json({ eligible: true });
        case "invitation":
          return Response.json({ status: "none" });
        case "invitation_inspection":
          collectedRequests.push(request);
          return collectedRequests.length === 1
            ? Response.json(
                { error: "private collector details" },
                { status: 503 },
              )
            : Response.json({ accepted: true });
        case "release":
          return Response.json({ accepted: true });
        default:
          assert.fail(`Unexpected worker operation: ${operation}`);
      }
    },
    browser: {
      invite: async () => {
        events.push("invite");
        assert.fail("An inspection cannot send an invite");
      },
      inspectInvitationSubmission: async (input) => {
        events.push("inspect");
        assert.deepEqual(input, {
          email: job.credential.email,
          fullName: job.fullName,
        });
        return diagnostic;
      },
    },
  });

  assert.deepEqual(await worker.tick(), { status: "waiting" });
  assert.deepEqual(await worker.tick(), { status: "waiting" });
  assert.deepEqual(await worker.tick(), { status: "waiting" });
  assert.deepEqual(events, [
    "credentials",
    "claim",
    "eligible",
    "invitation",
    "inspect",
    "invitation_inspection",
    "release",
    "credentials",
    "claim",
    "eligible",
    "invitation",
    "invitation_inspection",
    "release",
    "credentials",
    "claim",
    "eligible",
    "invitation",
    "release",
  ]);
  assert.deepEqual(
    collectedRequests,
    leaseIds.slice(0, 2).map((leaseId) => ({
      operation: "invitation_inspection",
      userId: job.userId,
      leaseId,
      report: diagnostic,
    })),
  );
  assert.deepEqual(
    info.mock.calls.map((call) => call.arguments),
    [
      [
        "[displayr-provisioning] invitation form inspected",
        JSON.stringify(diagnostic),
      ],
    ],
  );
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [["[displayr-provisioning] invitation form inspection report unavailable"]],
  );
});

test("invitation inspection runs again when the approved group or permission revision changes", async (t) => {
  t.mock.method(console, "info", () => {});
  const firstRevision = "a".repeat(64);
  const nextRevision = "b".repeat(64);
  const firstApproval = {
    invitationInspectionGroupId: "12",
    invitationInspectionRevision: firstRevision,
  };
  const secondApproval = { ...firstApproval, invitationInspectionRevision: nextRevision };
  const scopes = [
    {},
    firstApproval,
    firstApproval,
    secondApproval,
    { ...secondApproval, invitationInspectionGroupId: "14" },
    {},
  ];
  const inspectedGroups = [];
  const reports = [];
  let claimCount = 0;

  const worker = createProvisioningWorker({
    endpoint: "https://portal.example/api/internal/displayr/provisioning",
    secret: "x".repeat(32),
    viewers: new Map(),
    viewerIds: {},
    broker: { invalidate: () => {} },
    send: async (_url, { body }) => {
      const request = JSON.parse(body);
      switch (request.operation) {
        case "credentials":
          return Response.json({ records: [] });
        case "claim":
          return Response.json({ job: {
            ...scopes[claimCount],
            userId: "fixture-viewer",
            leaseId: `fixture-lease-${++claimCount}`,
            stage: "invitation_pending",
            invitationAttempted: true,
            inspectInvitationForm: true,
            credential: { email: "fixture@example.org", password: "fixture-password" },
          } });
        case "eligible":
          return Response.json({ eligible: true });
        case "invitation":
          return Response.json({ status: "none" });
        case "invitation_inspection":
          reports.push(request);
          return Response.json({ accepted: true });
        case "release":
          return Response.json({ accepted: true });
        default:
          assert.fail(`Unexpected worker operation: ${request.operation}`);
      }
    },
    browser: {
      inspectInvitationSubmission: async ({ groupId }) => {
        inspectedGroups.push(groupId);
        return { stage: "captured", directoryStatus: "absent", groupCount: groupId ? 1 : 0 };
      },
    },
  });

  for (const _ of scopes) {
    assert.deepEqual(await worker.tick(), { status: "waiting" });
  }
  assert.deepEqual(inspectedGroups, [undefined, undefined, "12", undefined, "12", undefined, "14", undefined]);
  assert.equal(reports.length, inspectedGroups.length);
  assert.deepEqual(
    reports.filter(({ variant }) => variant === "verified_group")
      .map(({ leaseId, groupId, revision }) => [leaseId, groupId, revision]),
    [
      ["fixture-lease-2", "12", firstRevision],
      ["fixture-lease-4", "12", nextRevision],
      ["fixture-lease-5", "14", nextRevision],
    ],
  );
});

test("a failed credential refresh preserves working identities and does not claim a job", async () => {
  const viewers = new Map([
    ["existing", { email: "e@example.org", password: "secret" }],
  ]);
  let calls = 0;
  const worker = createProvisioningWorker({
    endpoint: "https://portal.example/api/internal/displayr/provisioning",
    secret: "x".repeat(32),
    viewers,
    viewerIds: {},
    broker: { invalidate: () => assert.fail() },
    send: async () => {
      calls++;
      return new Response("", { status: 503 });
    },
  });
  await assert.rejects(worker.tick());
  assert.equal(calls, 1);
  assert(viewers.has("existing"));
});
