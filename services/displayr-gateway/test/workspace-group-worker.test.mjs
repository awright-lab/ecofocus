import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorkspaceGroupWorker } from "../workspace-group-worker.mjs";

const endpoint = "https://portal.example/api/internal/displayr/workspace-groups";
const secret = "x".repeat(32);
const companyId = "123";
const ownerMarker = "db3a2e3b-6616-4201-b4e9-fc41010956ea";
const ownedNotes = `EcoFocus portal workspace group ${ownerMarker}`;

function fixture({ job: jobOverrides, groups = [] } = {}) {
  const calls = [];
  const submissions = [];
  const job = {
    workspaceId: "workspace-market",
    workspaceName: "Market Insights",
    displayrCompanyId: companyId,
    ownerMarker,
    reservedName: null,
    createAttempted: false,
    leaseId: "57aa98c4-833a-4a40-ae3d-db40e8e6606a",
    reservedNames: [],
    ...jobOverrides,
  };
  let leased = false;
  let finished = false;
  const send = async (url, init) => {
    assert.equal(url.href, endpoint);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert(init.signal instanceof AbortSignal);
    assert.equal(init.headers.Authorization, `Bearer ${secret}`);
    const call = JSON.parse(init.body);
    calls.push(call);
    if (call.operation === "claim") {
      assert.deepEqual(call, { operation: "claim" });
      if (leased || finished) return Response.json({ job: null });
      leased = true;
      return Response.json({ job });
    }
    assert(leased);
    assert.equal(call.workspaceId, job.workspaceId);
    assert.equal(call.leaseId, job.leaseId);
    if (call.operation === "permit") {
      assert.equal(job.createAttempted, false);
      job.createAttempted = true;
      job.reservedName = call.groupName;
    } else if (call.operation === "finish") {
      finished = true;
    } else if (call.operation === "release") {
      leased = false;
    } else {
      assert.fail("Unexpected operation");
    }
    return Response.json({ accepted: true });
  };
  const browser = {
    listGroups: async () => groups.map(({ id, name }) => ({ id, name })),
    readGroup: async (id) => ({ ...groups.find((group) => group.id === id) }),
    createGroup: async ({ name, notes, authorizeSubmission }) => {
      assert.equal(await authorizeSubmission(), true);
      assert.equal(await authorizeSubmission(), false);
      submissions.push({ name, notes });
      groups.push({ id: "88", name, notes, exploreEnabled: false, membersCount: 0 });
    },
  };
  const worker = createWorkspaceGroupWorker({ endpoint, secret, companyId, browser, send });
  return { worker, calls, submissions, job, browser };
}

test("uses the first free normalized name and leaves an existing group untouched", async () => {
  const unrelated = {
    id: "51",
    name: "  MARKET   Insights  ",
    notes: "Keep this group",
    exploreEnabled: true,
    membersCount: 4,
  };
  const groups = [{ ...unrelated }];
  const { worker, calls, submissions } = fixture({
    groups,
    job: { reservedNames: ["Market Insights V2"] },
  });

  await worker.tick();

  assert.deepEqual(submissions, [{ name: "Market Insights v3", notes: ownedNotes }]);
  assert.deepEqual(groups[0], unrelated);
  assert.deepEqual(calls.map(({ operation }) => operation), ["claim", "permit", "finish", "release"]);
  assert.equal(calls[2].groupId, "88");
  assert.equal(calls[2].reason, null);
});

test("after an uncertain write, waits for the same group to appear without another permit", async () => {
  const groups = [];
  const { worker, job, calls, browser } = fixture({ groups });
  let createCalls = 0;
  browser.createGroup = async ({ authorizeSubmission }) => {
    createCalls += 1;
    if (createCalls === 1) throw new Error("Browser failed before authorization");
    assert.equal(await authorizeSubmission(), true);
    throw new Error("Connection lost after authorization");
  };

  await worker.tick();
  assert.equal(job.createAttempted, false);
  await worker.tick();
  assert.equal(job.createAttempted, true);
  await worker.tick();
  assert.equal(calls.some(({ operation }) => operation === "finish"), false);

  groups.push({
    id: "90",
    name: job.reservedName,
    notes: ownedNotes,
    exploreEnabled: false,
    membersCount: 0,
  });
  await worker.tick();

  assert.equal(createCalls, 2);
  assert.equal(calls.filter(({ operation }) => operation === "permit").length, 1);
  assert.equal(calls.find(({ operation }) => operation === "finish").groupId, "90");
});

test("reconciliation requires an unambiguous group with its exact marker, Explore off, and no members", async (t) => {
  const owned = { id: "90", name: "Market Insights", notes: ownedNotes, exploreEnabled: false, membersCount: 0 };
  const scenarios = [
    ["unrelated marker", [{ ...owned, notes: "Someone else's group" }]],
    ["marker in a longer note", [{ ...owned, notes: `Review: ${ownedNotes}` }]],
    ["Explore enabled", [{ ...owned, exploreEnabled: true }]],
    ["group has members", [{ ...owned, membersCount: 1 }]],
    ["ambiguous name", [owned, { ...owned, id: "91", name: "market insights" }]],
  ];

  for (const [label, groups] of scenarios) {
    await t.test(label, async () => {
      const { worker, calls, submissions } = fixture({
        groups,
        job: { reservedName: "Market Insights", createAttempted: true },
      });

      await worker.tick();

      assert.deepEqual(submissions, []);
      assert.deepEqual(calls.map(({ operation }) => operation), ["claim", "finish", "release"]);
      assert.equal(calls[1].reason, "group_ownership_unconfirmed");
      assert.equal("groupId" in calls[1], false);
    });
  }
});

test("a definitive preflight failure calls finish without acquiring a permit", async () => {
  const { worker, browser, calls } = fixture();
  browser.createGroup = async () => {
    throw Object.assign(new Error("Unrecognized template"), { code: "group_form_unavailable" });
  };

  await worker.tick();

  assert.deepEqual(calls.map(({ operation }) => operation), ["claim", "finish", "release"]);
  assert.equal(calls[1].reason, "group_form_unavailable");
  assert.equal("groupId" in calls[1], false);
});

test("rejects cross-company claims and prevents overlapping ticks", async () => {
  const wrongCompany = fixture({ job: { displayrCompanyId: "456" } });
  await assert.rejects(wrongCompany.worker.tick(), /Invalid Displayr workspace group job/);
  assert.deepEqual(wrongCompany.calls.map(({ operation }) => operation), ["claim"]);

  const { worker, browser, calls } = fixture();
  let unblockDirectory;
  const pendingDirectory = new Promise((resolve) => { unblockDirectory = resolve; });
  const listGroups = browser.listGroups;
  browser.listGroups = async () => {
    await pendingDirectory;
    return listGroups();
  };

  const first = worker.tick();
  await worker.tick();
  assert.deepEqual(calls.map(({ operation }) => operation), ["claim"]);
  unblockDirectory();
  await first;
  assert.deepEqual(calls.map(({ operation }) => operation), ["claim", "permit", "finish", "release"]);
});
