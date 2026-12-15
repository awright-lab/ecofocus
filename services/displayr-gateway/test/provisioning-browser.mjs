import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createProvisioningBrowser } from "../provisioning-browser.mjs";
const email =
  "displayr-provisioning+" + "a".repeat(32) + "@ecofocusworldwide.com";
const origin = "https://app.displayr.com";
const directoryUrl = `${origin}/MyAccount?company_id=984256&tab=company`;
const member = (address, id = "9") =>
  `<tr><td><a href="/User?company_id=984256&user_id=${id}">Viewer</a></td><td>${address}</td></tr>`;
const directory = (rows = "", invitation = "", extra = "") =>
  `<table>${member("existing@example.org")}${rows}</table><table><tr><th>Email</th><th>Invited By</th><th>Last Sent</th></tr>${invitation}</table><a href="/User?company_id=984256">New User</a>${extra}`;
const form = () =>
  `<form method="post" action="/User/AjaxNewUser"><input type="hidden" id="txtCompanyID" name="company_id" value="984256"><input type="hidden" id="txtDuplicatesOK" name="duplicates_ok" value="false"><input type="hidden" id="cboUserType" name="cboUserType" value="fixture-viewer"><input id="txtName" name="txtName" type="text"><input id="txtEmail" name="txtEmail" type="email"><textarea id="txtNotes" name="txtNotes"></textarea><select id="cboGroupMembershipSelect" name="cboGroupMembership" multiple><option value="2981029" selected>Dummy 2 Corp</option><option value="2886364" selected>Administrators</option></select><input type="submit" id="btnSave" value="Save"></form>`;
function fixture(
  html,
  formHtml = form(),
  {
    responseTimeout,
    requestTimeout,
    attached,
    respondToPost = (route) => route.fulfill({ status: 200, body: "Saved" }),
    saveError,
  } = {},
) {
  let writes = 0;
  let postAttempts = 0;
  let directoryReloads = 0;
  let notifySecondPost;
  const secondPost = new Promise((resolve) => {
    notifySecondPost = resolve;
  });
  const fake = {
    launch: async (options) => {
      const browser = await chromium.launch({ ...options, args: ["--host-resolver-rules=MAP * ~NOTFOUND"] }),
        newContext = browser.newContext.bind(browser);
      browser.newContext = async (options) => {
        const context = await newContext(options),
          route = context.route.bind(context);
        if (responseTimeout || requestTimeout || saveError) {
          const newPage = context.newPage.bind(context);
          context.newPage = async () => {
            const page = await newPage();
            if (responseTimeout) {
              const waitForResponse = page.waitForResponse.bind(page);
              page.waitForResponse = (predicate) =>
                waitForResponse(predicate, { timeout: responseTimeout });
            }
            if (requestTimeout) {
              const waitForRequest = page.waitForRequest.bind(page);
              page.waitForRequest = (predicate) =>
                waitForRequest(predicate, { timeout: requestTimeout });
            }
            if (saveError) {
              const locate = page.locator.bind(page);
              page.locator = (selector, options) => {
                const locator = locate(selector, options);
                if (selector === "#btnSave") {
                  const click = locator.click.bind(locator);
                  locator.click = async (options) => {
                    await click(options);
                    throw saveError;
                  };
                }
                return locator;
              };
            }
            return page;
          };
        }
        context.route = async (pattern, guard) =>
          route(pattern, async (r) => {
            if (r.request().method() === "POST" && ++postAttempts === 2)
              notifySecondPost();
            const htmlResponse = new URL(r.request().url()).pathname === "/MyAccount" ? html : formHtml;
            return guard({
              request: () => r.request(),
              abort: () => r.abort(),
              async fetch(options) {
                assert.equal(r.request().method(), "GET");
                assert.equal(options.maxRedirects, 0);
                if (r.request().url() === directoryUrl) directoryReloads += 1;
                return { ok: () => true, html: htmlResponse };
              },
              fulfill: ({ response }) => r.fulfill({ contentType: "text/html; charset=utf-8", body: response.html }),
              continue: async () => {
                const req = r.request(),
                  url = new URL(req.url());
                if (req.method() === "POST") {
                  writes++;
                  const data = new URLSearchParams(req.postData());
                  assert.equal(data.get("txtEmail"), email);
                  assert.deepEqual(data.getAll("cboGroupMembership"), []);
                  assert.equal(data.get("company_id"), "984256");
                  assert.equal(data.get("duplicates_ok"), "false");
                  return respondToPost(r);
                }
                if (url.pathname === "/MyAccount") {
                  assert.equal(url.searchParams.get("tab"), "company");
                  return r.fulfill({ contentType: "text/html", body: html });
                }
                return r.fulfill({ contentType: "text/html", body: formHtml });
              },
            });
          });
        return context;
      };
      return browser;
    },
  };
  return {
    adapter: createProvisioningBrowser({
      chromium: fake,
      authenticateAdmin: async () => [],
      withCompanySession: attached ? async (action) => {
        const browser = await fake.launch({ headless: true, executablePath: process.env.TEST_CHROME_PATH });
        try {
          const context = await browser.newContext({ serviceWorkers: "block" });
          const page = await context.newPage();
          const preload = (route) => route.request().url() === directoryUrl
            ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html })
            : route.abort();
          await page.route("**/*", preload);
          await page.goto(directoryUrl);
          await page.unroute("**/*", preload);
          return await action({ page, context, companyId: "984256" });
        } finally {
          await browser.close();
        }
      } : undefined,
      companyId: "984256",
      executablePath: process.env.TEST_CHROME_PATH,
    }),
    writes: () => writes,
    postAttempts: () => postAttempts,
    directoryReloads: () => directoryReloads,
    secondPost,
  };
}
test("directory distinguishes existing users, invitations, duplicates and incomplete lists", async () => {
  for (const [html, expected] of [
    [directory(member(email)), "active"],
    [
      directory(
        "",
        `<tr><td>${email}</td><td><a href="/Resend">Resend</a></td></tr>`,
      ),
      "invited",
    ],
    [directory(member(email) + member(email, "10")), "ambiguous"],
    [directory(), "absent"],
    [directory().replaceAll('href="/User?', 'href="User?'), "absent"],
    [
      directory(member(email)).replaceAll('href="/User?', 'href="User?'),
      "active",
    ],
    [directory("", "", '<input type="search">'), "unknown"],
    ["<table>" + member("existing@example.org") + "</table>", "unknown"],
  ]) {
    const f = fixture(html),
      result = await f.adapter.inspect(email);
    assert.equal(result.status, expected);
    if (expected === "unknown") {
      assert.match(result.diagnostic, /^shape_[0-9]+_[0-9]+_[0-9]+_[01]$/);
      assert(!JSON.stringify(result).includes(email));
    }
    assert.equal(f.writes(), 0);
  }
});
test("creation rechecks absence and submits exactly once with zero groups", async () => {
  const f = fixture(directory());
  let authorizations = 0;
  await f.adapter.invite({ email, fullName: "Fixture viewer" }, async () => {
    authorizations++;
    assert.equal(f.postAttempts(), 1);
    assert.equal(f.writes(), 0);
    return true;
  });
  assert.equal(authorizations, 1);
  assert.equal(f.writes(), 1);
});
test("the invitation response timeout starts after the intercepted POST receives its permit", async () => {
  const f = fixture(directory(), form(), { responseTimeout: 500 });
  let authorizations = 0;
  const result = await f.adapter.invite(
    { email, fullName: "Fixture viewer" },
    async () => {
      authorizations++;
      await delay(750);
      assert.equal(f.writes(), 0);
      return true;
    },
  );
  assert.deepEqual(result, { submitted: true });
  assert.equal(authorizations, 1);
  assert.equal(f.postAttempts(), 1);
  assert.equal(f.writes(), 1);
});
test("a second POST cannot obtain authorization while the first is awaiting its permit", async () => {
  const duplicateSubmission = `${form()}<script>
    document.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      const submittedForm = event.currentTarget;
      const request = { method: 'POST', body: new URLSearchParams(new FormData(submittedForm)) };
      fetch(submittedForm.action, request).catch(() => {});
      fetch(submittedForm.action, request).catch(() => {});
    });
  </script>`;
  const f = fixture(directory(), duplicateSubmission);
  let authorizations = 0;
  await f.adapter.invite({ email, fullName: "Fixture viewer" }, async () => {
    authorizations++;
    await f.secondPost;
    assert.equal(f.writes(), 0);
    return true;
  });
  assert.equal(f.postAttempts(), 2);
  assert.equal(authorizations, 1);
  assert.equal(f.writes(), 1);
});
test("an ordinary click without a POST spends no permit and a refused permit prevents the POST", async () => {
  const noPost = fixture(
    directory(),
    form().replace("<form ", '<form onsubmit="return false" '),
    { responseTimeout: 2500 },
  );
  await assert.rejects(
    noPost.adapter.invite({ email, fullName: "Fixture viewer" }, async () =>
      assert.fail("No POST to authorize"),
    ),
  );
  assert.equal(noPost.postAttempts(), 0);
  assert.equal(noPost.writes(), 0);

  const refused = fixture(directory(), form(), { responseTimeout: 2500 });
  let authorizations = 0;
  await assert.rejects(
    refused.adapter.invite({ email, fullName: "Fixture viewer" }, async () => {
      authorizations++;
      return false;
    }),
  );
  assert.equal(refused.postAttempts(), 1);
  assert.equal(authorizations, 1);
  assert.equal(refused.writes(), 0);
});
test("a rejected invitation POST logs the HTTP status without the response body", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const f = fixture(directory(), form(), {
    respondToPost: (route) =>
      route.fulfill({ status: 403, body: `Private rejection for ${email}` }),
  });
  await assert.rejects(
    f.adapter.invite({ email, fullName: "Fixture viewer" }, async () => true),
  );
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [
      [
        "[displayr-provisioning] invitation submission failed",
        { stage: "http_response", status: 403 },
      ],
    ],
  );
  assert.equal(f.postAttempts(), 1);
  assert.equal(f.writes(), 1);
});
test("an admitted AJAX POST without a response logs a response timeout separately from Save", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const ajaxForm = `${form()}<script>
    document.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      const form = event.currentTarget;
      fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)) }).catch(() => {});
    });
  </script>`;
  const f = fixture(directory(), ajaxForm, {
    responseTimeout: 2500,
    respondToPost: () => {},
  });
  await assert.rejects(
    f.adapter.invite({ email, fullName: "Fixture viewer" }, async () => true),
  );
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [
      [
        "[displayr-provisioning] invitation submission failed",
        {
          stage: "response_wait",
          responseTimedOut: true,
          saveTimedOut: false,
          forwardFailed: false,
          networkFailure: null,
        },
      ],
    ],
  );
  assert.equal(f.postAttempts(), 1);
  assert.equal(f.writes(), 1);
});
test("a successful invitation response is retained when Save reports a later error", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const info = t.mock.method(console, "info", () => {});
  const f = fixture(directory(), form(), {
    saveError: Error("Fixture Save finished with a later error"),
  });
  assert.deepEqual(
    await f.adapter.invite(
      { email, fullName: "Fixture viewer" },
      async () => true,
    ),
    { submitted: true },
  );
  assert.equal(warn.mock.callCount(), 0);
  assert.deepEqual(
    info.mock.calls.map((call) => call.arguments),
    [
      [
        "[displayr-provisioning] invitation HTTP response received",
        { status: 200 },
      ],
    ],
  );
  assert.equal(f.postAttempts(), 1);
  assert.equal(f.writes(), 1);
});
test("existing viewer or changed creation form prevents writes", async () => {
  for (const [html, body] of [
    [directory(member(email)), form()],
    [directory(), form().replace("AjaxNewUser", "AjaxEditUser")],
    [directory(), form().replace('value="false"', 'value="true"')],
  ]) {
    const f = fixture(html, body);
    let authorizations = 0;
    await assert.rejects(
      f.adapter.invite({ email, fullName: "Fixture viewer" }, async () => {
        authorizations++;
        return false;
      }),
    );
    assert.equal(authorizations, 0);
    assert.equal(f.writes(), 0);
  }
});

test("an invitation form inspection captures field presence and blocks the POST", async () => {
  const inspectedForm = form().replace(
    "</form>",
    '<input type="hidden" name="csrf" value="fixture-secret"></form>',
  );
  const f = fixture(directory(), inspectedForm);
  assert.deepEqual(
    await f.adapter.inspectInvitationSubmission({ email, fullName: "Fixture viewer" }),
    {
      encoding: "form",
      stage: "captured",
      directoryStatus: "absent",
      bodyParsed: true,
      companyMatches: true,
      emailMatches: true,
      namePresent: true,
      userTypePresent: true,
      groupFieldPresent: false,
      groupCount: 0,
      selectedGroupMatches: true,
      duplicatesSafe: true,
      groupRequired: false,
      initialGroupCount: 2,
      csrfFieldPresent: true,
      csrfHeaderPresent: false,
      csrfCookiePresent: false,
      xhr: false,
    },
  );
  assert.equal(f.postAttempts(), 1);
  assert.equal(f.writes(), 0);
});

test("form inspection retains the prepared fields when Save emits no request", async () => {
  const blockedForm = `${form()}<script>
    document.querySelector("form").addEventListener("submit", event => event.preventDefault());
  </script>`;
  const f = fixture(directory(), blockedForm, { requestTimeout: 800 });
  const report = await f.adapter.inspectInvitationSubmission({
    email,
    fullName: "Fixture viewer",
  });
  assert.equal(report.stage, "save_capture");
  assert.equal(report.directoryStatus, "absent");
  assert.equal(report.emailMatches, true);
  assert.equal(report.groupFieldPresent, false);
  assert.equal(report.initialGroupCount, 2);
  assert.equal(f.postAttempts(), 0);
  assert.equal(f.writes(), 0);
});

test("the authenticated dry run captures zero or one exact group and aborts every POST", async () => {
  const ajaxForm = `${form().replace(' value="2981029" selected>Dummy 2 Corp</option>', ' value="7">Other</option>')}
    <script>
      const form = document.querySelector('form');
      setTimeout(() => {
        const group = document.createElement('option');
        group.value = '2981029';
        group.textContent = 'Dummy 2 Corp';
        document.getElementById('cboGroupMembershipSelect').append(group);
      }, 120);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const fields = new URLSearchParams(new FormData(form));
        const review = fields.has('cboGroupMembership');
        if (review) fields.set('duplicates_ok', 'true');
        fetch('/User/Delete', { method: 'POST' }).catch(() => {});
        fetch(form.action, {
          method: 'POST', body: fields,
          headers: {'X-Requested-With': 'XMLHttpRequest', 'X-CSRF-Token':'fixture-private-token'},
        }).catch(() => {});
      });
    </script>`;
  const f = fixture(directory(), ajaxForm, { attached: true });
  assert.equal((await f.adapter.inspect(email)).status, "absent");
  for (const groupId of [undefined, "2981029"]) {
    const report = await f.adapter.inspectInvitationSubmission({ email, fullName: "Fixture viewer", groupId });
    assert.equal(report.stage, "captured", JSON.stringify(report));
    assert.equal(report.directoryStatus, "absent");
    assert.equal(report.selectedGroupMatches, true);
    assert.equal(report.groupCount, groupId ? 1 : 0);
    assert.equal(report.duplicatesSafe, !groupId);
    assert.equal(report.xhr, true);
    assert.equal(report.csrfHeaderPresent, true);
    assert.doesNotMatch(JSON.stringify(report), /2981029|Dummy 2 Corp|fixture-private-token|@ecofocusworldwide/);
  }
  assert.equal(f.directoryReloads(), 0);
  assert.equal(f.postAttempts(), 4);
  assert.equal(f.writes(), 0);
});

test("the attached dry run rejects a privileged group and reports an ambiguous directory", async () => {
  const group = fixture(directory(), form(), { attached: true });
  const unavailable = await group.adapter.inspectInvitationSubmission({ email, fullName: "Fixture viewer", groupId: "2886364" });
  assert.equal(unavailable.stage, "prepare_form");
  assert.equal(group.postAttempts(), 0);
  const ambiguous = fixture(directory(member(email) + member(email, "10")), form(), { attached: true });
  assert.deepEqual(await ambiguous.adapter.inspectInvitationSubmission({ email, fullName: "Fixture viewer" }), {
    stage: "directory", directoryStatus: "ambiguous",
  });
  assert.equal(ambiguous.postAttempts(), 0);
  assert.equal(ambiguous.directoryReloads(), 0);
});
