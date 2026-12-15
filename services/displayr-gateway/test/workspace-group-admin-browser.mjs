import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { createWorkspaceGroupAdmin } from "../workspace-group-admin.mjs";

const origin = "https://app.displayr.com";
const companyId = "123";
const directoryUrl = `${origin}/MyAccount?company_id=${companyId}&tab=company`;
const notes = "EcoFocus portal workspace group db3a2e3b-6616-4201-b4e9-fc41010956ea";
const groupPath = "/FixtureGroup";
const createPath = "/FixtureGroup/Create";
const contract = {
  groupPath,
  groupIdParameter: "group_id",
  groupCompanyInUrl: true,
  newGroupPath: groupPath,
  newGroupCompanyInUrl: true,
  createPath,
  createCompanyInUrl: false,
  selectors: {
    groupTable: "#groups",
    name: "#name",
    notes: "#notes",
    explore: "#explore",
    save: "#save",
    company: "#company",
    members: "#members",
    memberRow: ".member",
  },
  payload: {
    company: "fixtureCompany",
    name: "fixtureName",
    notes: "fixtureNotes",
    explore: "fixtureExplore",
    exploreOn: ["on"],
    tokenFields: ["fixtureToken"],
  },
};

function fixture({
  changeNameOnSubmit = false,
  clearExploreOnSubmit = false,
  extraField = false,
  createMembers = 0,
  withoutMemberSelectors = false,
  membershipResponse = "valid",
  attached = false,
  sessionCompanyId = companyId,
  visibleSearch = false,
  builtIn = false,
  saveDisabled = false,
} = {}) {
  const groups = [
    { id: "1", name: "Administrators", notes: "", exploreEnabled: true, membersCount: 1 },
    { id: "2", name: "Create/Edit Documents", notes: "", exploreEnabled: false, membersCount: 0 },
    { id: "3", name: "View Documents", notes: "", exploreEnabled: false, membersCount: 0 },
  ];
  const writes = [];
  const attempts = [];
  const reads = [];
  const navigations = [];
  let sessions = 0;
  const expires = Math.floor(Date.now() / 1000) * 1000 + 120_000;
  const groupPath = builtIn ? "/Group" : contract.groupPath;

  function directory(delayLink = false) {
    const rows = groups.map(({ id, name }) =>
      `<tr><td><a href="${groupPath}?company_id=${companyId}&amp;group_id=${id}">${name}</a></td><td><a href="/Delete">Delete</a></td></tr>`
    );
    const createLink = `<a href="${groupPath}?company_id=${companyId}">+ New User Group</a>`;
    return `<table id="groups">
      <thead><tr><th>Name</th><th></th></tr></thead>
      <tbody>${rows.join("")}</tbody>
    </table>
    ${delayLink ? `<script>setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(createLink)}), 120)</script>` : createLink}
    <a hidden href="${groupPath}?company_id=${companyId}">+ New User Group</a>
    <input type="search" ${visibleSearch ? "" : "hidden"}>`;
  }

  function form() {
    if (builtIn) return `<h1>New User Group</h1><form id="group-form">
      <input id="group_title" type="text">
      <textarea id="group_notes"></textarea>
      <input id="chkCanExplore" type="checkbox" hidden>
      <button type="button" data-testid="group-save-button" ${saveDisabled ? "disabled" : ""}>Save</button>
    </form>`;
    return `<h1>New User Group</h1><form method="post" action="${createPath}">
      <input id="company" name="fixtureCompany" type="hidden" value="${companyId}">
      <label for="name">Group</label>
      <input id="name" name="fixtureName">
      <label for="notes">Notes</label>
      <textarea id="notes" name="fixtureNotes"></textarea>
      <input id="explore" name="fixtureExplore" type="checkbox">
      <label for="explore">Users in this group can Explore</label>
      <input name="fixtureToken" type="hidden" value="token">
      ${extraField ? '<input name="unexpected" type="hidden" value="x">' : ""}
      <button id="save" type="submit">Save</button>
    </form>
    ${createMembers ? `<section id="members">${'<div class="member">fixture</div>'.repeat(createMembers)}</section>` : ""}
    ${changeNameOnSubmit
      ? '<script>document.querySelector("form").onsubmit = () => { document.querySelector("#name").value = "Unexpected name"; };</script>'
      : ""}
    ${clearExploreOnSubmit
      ? '<script>document.querySelector("form").onsubmit = () => { document.querySelector("#explore").checked = false; };</script>'
      : ""}`;
  }

  const fakeChromium = {
    async launch(launchOptions) {
      sessions += 1;
      const browser = await chromium.launch({
        ...launchOptions,
        args: ["--host-resolver-rules=MAP * ~NOTFOUND"],
      });
      const createContext = browser.newContext.bind(browser);
      browser.newContext = async (options) => {
        const context = await createContext(options);
        const addCookies = context.addCookies.bind(context);
        context.addCookies = async (cookies) => {
          assert.deepEqual(cookies.map((cookie) => cookie.expires), [expires / 1000, -1]);
          await addCookies(cookies);
        };

        context.request.get = async (href, options) => {
          const url = new URL(href);
          const details = url.pathname === "/Group/GetGroupDetails";
          assert.equal(url.origin, origin);
          assert(details || url.pathname === "/Group/AjaxGetGroupMembers");
          assert.equal(options.maxRedirects, 0);
          assert.equal(options.maxRetries, 0);
          assert.equal(options.headers.Accept, "application/json");
          assert.equal(options.headers["X-Requested-With"], "XMLHttpRequest");
          const id = url.searchParams.get("group_id");
          const group = groups.find((candidate) => candidate.id === id);
          assert(group);
          reads.push(url.href);
          const body = details
            ? { Name: group.name, Notes: group.notes || null, CanExplore: group.exploreEnabled }
            : membershipResponse === "missing" ? {} : membershipResponse === "malformed"
              ? { members: {} } : { members: Array.from({ length: group.membersCount }, () => ({})) };
          return {
            ok: () => details || membershipResponse !== "redirect",
            url: () => url.href,
            headers: () => ({ "content-type": "application/json; charset=utf-8" }),
            json: async () => body,
          };
        };

        // Fulfill only requests the adapter explicitly forwards. No live network is used.
        const installRoute = context.route.bind(context);
        context.route = (pattern, guard) => installRoute(pattern, (route) => guard({
          request: () => {
            const request = route.request();
            if (builtIn && request.method() === "POST") attempts.push({
              url: request.url(),
              headers: request.headers(),
              fields: Array.from(new URLSearchParams(request.postData())),
              type: request.resourceType(),
            });
            return request;
          },
          abort: () => route.abort(),
          async fetch(fetchOptions) {
            const request = route.request();
            const url = new URL(request.url());
            if (request.method() === "POST") {
              const fields = Object.fromEntries(new URLSearchParams(request.postData()));
              writes.push({ url: url.href, fields, fetchOptions });
              groups.push({
                id: "99",
                name: builtIn ? fields.txtName : fields.fixtureName,
                notes: builtIn ? fields.txtNotes : fields.fixtureNotes,
                exploreEnabled: builtIn ? fields.chkCanExplore === "true" : "fixtureExplore" in fields,
                membersCount: 0,
              });
              return { ok: () => true, body: "<p>Saved</p>" };
            }
            assert.equal(request.method(), "GET");
            assert.equal(url.origin, origin);
            assert.equal(url.searchParams.get("company_id"), companyId);
            assert(!url.searchParams.has("group_id"), "Readback never loads the group edit page");
            assert(["/MyAccount", groupPath].includes(url.pathname));
            navigations.push(url.href);
            const body = url.pathname === "/MyAccount" ? directory() : form();
            return { ok: () => true, body };
          },
          fulfill: ({ response }) => route.fulfill({ contentType: "text/html; charset=utf-8", body: response.body }),
        }));
        return context;
      };
      return browser;
    },
  };
  const withCompanySession = attached ? async (action) => {
    const browser = await fakeChromium.launch({ headless: true, executablePath: process.env.TEST_CHROME_PATH });
    try {
      const context = await browser.newContext({ serviceWorkers: "block" });
      const page = await context.newPage();
      const preloadedDirectory = (route) => route.request().url() === directoryUrl
        ? route.fulfill({ contentType: "text/html; charset=utf-8", body: directory(true) })
        : route.abort();
      await page.route("**/*", preloadedDirectory);
      await page.goto(directoryUrl);
      await page.unroute("**/*", preloadedDirectory);
      return await action({ page, context, companyId: sessionCompanyId });
    } finally {
      await browser.close();
    }
  } : undefined;
  const admin = createWorkspaceGroupAdmin({
    chromium: attached ? undefined : fakeChromium,
    authenticateAdmin: attached ? undefined : async () => [
      { name: "fixture-session", value: "fixture", domain: "app.displayr.com", path: "/", secure: true, expires },
      { name: "fixture-ephemeral", value: "fixture", domain: "app.displayr.com", path: "/", secure: true },
    ],
    withCompanySession,
    companyId,
    executablePath: process.env.TEST_CHROME_PATH,
    contract: builtIn ? undefined : withoutMemberSelectors
      ? { ...contract, selectors: { ...contract.selectors, members: undefined, memberRow: undefined } }
      : contract,
  });
  return { admin, attempts, reads, writes, navigations, getSessionCount: () => sessions };
}

test("a name collision or a changed submission stops before a permit or write", async () => {
  for (const [name, options, expectedError] of [
    ["VIEW Documents", {}, undefined],
    ["Pilot", { changeNameOnSubmit: true }, { code: "group_form_unavailable" }],
    ["Pilot", { clearExploreOnSubmit: true }, { code: "group_form_unavailable" }],
    ["Pilot", { extraField: true }, { code: "group_form_unavailable" }],
    ["Pilot", { createMembers: 1 }, { code: "group_form_unavailable" }],
  ]) {
    const { admin, writes } = fixture(options);
    let permits = 0;
    await assert.rejects(admin.createGroup({
      name,
      notes,
      authorizeSubmission: async () => {
        permits += 1;
        return true;
      },
    }), expectedError);
    assert.equal(permits, 0);
    assert.deepEqual(writes, []);
  }
});

test("an accepted permit creates one empty group and verifies Explore is checked", async () => {
  const { admin, reads, writes } = fixture({ withoutMemberSelectors: true });
  assert.equal((await admin.listGroups()).length, 3);
  assert.equal((await admin.readGroup("1")).membersCount, 1);

  await assert.rejects(admin.createGroup({ name: "Pilot", notes, authorizeSubmission: async () => false }));
  assert.deepEqual(writes, []);

  let permits = 0;
  await admin.createGroup({
    name: "Pilot",
    notes,
    authorizeSubmission: async () => {
      assert.deepEqual(writes, []);
      permits += 1;
      return true;
    },
  });
  assert.equal(permits, 1);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].url, origin + createPath);
  assert.equal(writes[0].fetchOptions.maxRedirects, 0);
  assert.equal(writes[0].fetchOptions.maxRetries, 0);
  assert.deepEqual(writes[0].fields, {
    fixtureCompany: companyId,
    fixtureName: "Pilot",
    fixtureNotes: notes,
    fixtureExplore: "on",
    fixtureToken: "token",
  });
  assert.deepEqual((await admin.listGroups()).at(-1), { id: "99", name: "Pilot" });
  assert.deepEqual(await admin.readGroup("99"), {
    id: "99", name: "Pilot", notes, exploreEnabled: true, membersCount: 0,
  });
  assert.deepEqual(reads, [
    `${origin}/Group/GetGroupDetails?company_id=${companyId}&group_id=1`,
    `${origin}/Group/AjaxGetGroupMembers?group_id=1`,
    `${origin}/Group/GetGroupDetails?company_id=${companyId}&group_id=99`,
    `${origin}/Group/AjaxGetGroupMembers?group_id=99`,
  ]);
  assert.equal(writes.length, 1);
});

test("requires a verified directory link and a valid membership response", async () => {
  const unrelated = fixture();
  await assert.rejects(unrelated.admin.readGroup("95"), /browser unavailable/);
  assert.deepEqual(unrelated.reads, []);
  for (const membershipResponse of ["missing", "malformed", "redirect"]) {
    const { admin, reads, writes } = fixture({ membershipResponse });
    await assert.rejects(admin.readGroup("1"), /browser unavailable/);
    assert.deepEqual(reads, [
      `${origin}/Group/GetGroupDetails?company_id=${companyId}&group_id=1`,
      `${origin}/Group/AjaxGetGroupMembers?group_id=1`,
    ]);
    assert.deepEqual(writes, []);
  }
});

test("one authenticated job reuses the loaded directory, refreshes after creation, and verifies the saved group", async () => {
  const { admin, writes, navigations, reads, getSessionCount } = fixture({ attached: true });
  await admin.withJob(async ({ listGroups, createGroup, readGroup }) => {
    assert.equal((await listGroups()).length, 3);
    assert.deepEqual(navigations, []);
    await createGroup({ name: "Pilot", notes, authorizeSubmission: async () => true });
    assert.deepEqual(navigations, [`${origin}${groupPath}?company_id=${companyId}`]);
    assert.equal((await listGroups()).length, 4);
    assert.deepEqual(await readGroup("99"), {
      id: "99", name: "Pilot", notes, exploreEnabled: true, membersCount: 0,
    });
  });
  assert.deepEqual(navigations, [`${origin}${groupPath}?company_id=${companyId}`, directoryUrl]);
  assert.equal(getSessionCount(), 1);
  assert.equal(writes.length, 1);
  assert.equal(reads.length, 2);
  assert.equal((await admin.withJob((session) => session.listGroups())).length, 4);
  assert.equal(getSessionCount(), 2);
  assert.equal(navigations.length, 2);
});

test("an attached job requires the right company and a complete group directory", async () => {
  for (const options of [{ sessionCompanyId: "456" }, { visibleSearch: true }]) {
    const { admin, reads, writes, navigations } = fixture({ attached: true, ...options });
    await assert.rejects(admin.withJob((session) => session.readGroup("1")), /browser unavailable/);
    assert.deepEqual(reads, []);
    assert.deepEqual(writes, []);
    assert.deepEqual(navigations, []);
  }
});

test("the built-in form sends only the checked Explore payload through the permit guard", async () => {
  const { admin, attempts, writes } = fixture({ builtIn: true, attached: true });
  const name = "Pilot & Café + survey";
  const expected = [
    ["company_id", companyId],
    ["txtName", name],
    ["txtNotes", notes],
    ["chkCanExplore", "true"],
  ];
  let permits = 0;
  await assert.rejects(admin.withJob((session) => session.createGroup({
    name,
    notes,
    authorizeSubmission: async () => {
      permits += 1;
      assert.deepEqual(writes, []);
      return false;
    },
  })), /browser unavailable/);
  assert.equal(permits, 1);
  assert.deepEqual(writes, []);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].url, `${origin}/Group/AjaxNewGroup`);
  assert.equal(attempts[0].type, "fetch");
  assert.equal(attempts[0].headers["x-requested-with"], "XMLHttpRequest");
  assert.match(attempts[0].headers["content-type"], /^application\/x-www-form-urlencoded\b/);
  assert.deepEqual(attempts[0].fields, expected);

  await admin.withJob(async (session) => {
    await session.createGroup({ name, notes, authorizeSubmission: async () => true });
    assert.deepEqual(await session.readGroup("99"), {
      id: "99", name, notes, exploreEnabled: true, membersCount: 0,
    });
  });
  assert.equal(attempts.length, 2);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].fields, Object.fromEntries(expected));

  const blocked = fixture({ builtIn: true, attached: true, saveDisabled: true });
  await assert.rejects(blocked.admin.createGroup({
    name, notes, authorizeSubmission: async () => { assert.fail("Disabled Save cannot authorize creation"); },
  }), { code: "group_form_unavailable" });
  assert.deepEqual(blocked.attempts, []);
  assert.deepEqual(blocked.writes, []);
});
