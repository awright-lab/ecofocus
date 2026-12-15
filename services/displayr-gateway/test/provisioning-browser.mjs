import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createProvisioningBrowser } from "../provisioning-browser.mjs";
const email =
  "displayr-provisioning+" + "a".repeat(32) + "@ecofocusworldwide.com";
const origin = "https://app.displayr.com";
const directoryUrl = `${origin}/MyAccount?company_id=984256&tab=company`;
const bootstrapUrl = `${origin}/User/CurrentUserInfo?company_id=984256`;
const inviteUrl = `${origin}/User/AjaxNewUser`;
const member = (address, id = "9") =>
  `<tr><td><a href="/User?company_id=984256&user_id=${id}">Viewer</a></td><td>${address}</td></tr>`;
const directory = (rows = "", invitation = "", extra = "") =>
  `<table>${member("existing@example.org")}${rows}</table><table><tr><th>Email</th><th>Invited By</th><th>Last Sent</th></tr>${invitation}</table><a href="/User?company_id=984256">New User</a>${extra}`;
const form = ({ bootstrap = false, native = false } = {}) =>
  `<form id="administer-user-form" method="post" action="/User/AjaxNewUser"><input type="hidden" id="txtCompanyID" name="company_id" value="984256"><input type="hidden" id="txtDuplicatesOK" name="duplicates_ok" value="false"><input type="hidden" id="cboUserType" name="cboUserType" value="fixture-viewer"><input id="txtName" name="txtName" type="text"><input id="txtEmail" name="txtEmail" type="email"><textarea id="txtNotes" name="txtNotes"></textarea><select id="cboGroupMembershipSelect" name="cboGroupMembership" multiple><option value="2981029" selected>Dummy 2 Corp</option><option value="2886364" selected>Administrators</option></select><input type="submit" id="btnSave" value="Save"></form><script>
    (() => {
      const form = document.getElementById("administer-user-form");
      window.fixtureSend = (target, fields = new URLSearchParams(new FormData(target)), headers = {}) => {
        const request = new XMLHttpRequest();
        request.open("POST", target.action);
        request.setRequestHeader("X-Requested-With", "XMLHttpRequest");
        for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
        request.send(fields);
      };
      const initialize = () => {
        const submit = (event) => {
          if (event.target !== form || event.defaultPrevented || ${native}) return;
          event.preventDefault();
          window.fixtureSend(form);
        };
        const click = () => {};
        document.addEventListener("submit", submit);
        form.addEventListener("click", click);
        window.jQuery = { _data: (element, key) => element === form && key === "events" ? {
          submit: [{ namespace: "form-plugin", handler: submit }],
          click: [{ namespace: "form-plugin", handler: click }],
        } : undefined };
      };
      if (${bootstrap}) {
        fetch(${JSON.stringify(bootstrapUrl)}, { method: "POST", body: "not bodyless" }).catch(() => {});
        fetch(${JSON.stringify(bootstrapUrl)}, { method: "POST" })
          .then((response) => response.json()).then(initialize).catch(() => {});
      } else initialize();
    })();
  </script>`;
function fixture(
  html,
  formHtml = form(),
  {
    responseTimeout,
    requestTimeout,
    attached,
    bootstrapDelay = 0,
    csrfCookie = false,
    respondToPost = (route) => route.fulfill({ status: 200, body: "Saved" }),
    saveError,
  } = {},
) {
  let writes = 0;
  let postAttempts = 0;
  let directoryReloads = 0;
  let bootstrapReads = 0;
  const repairedWrites = [];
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
            const bootstrap = r.request().url() === bootstrapUrl;
            if (!bootstrap && r.request().method() === "POST" && ++postAttempts === 2)
              notifySecondPost();
            const htmlResponse = new URL(r.request().url()).pathname === "/MyAccount" ? html : formHtml;
            return guard({
              request: () => r.request(),
              abort: () => r.abort(),
              async fetch(options) {
                assert.equal(options.maxRedirects, 0);
                assert.equal(options.maxRetries, 0);
                if (bootstrap) {
                  const request = r.request();
                  assert.equal(request.method(), "POST");
                  assert.equal(request.resourceType(), "fetch");
                  assert.equal(request.postDataBuffer()?.length ?? 0, 0);
                  bootstrapReads += 1;
                  await delay(bootstrapDelay);
                  const contentType = "application/json; charset=utf-8";
                  return {
                    ok: () => true,
                    status: () => 200,
                    headers: () => ({ "content-type": contentType }),
                    json: async () => ({}),
                    contentType,
                    html: "{}",
                  };
                }
                if (r.request().url() === inviteUrl && r.request().method() === "POST") {
                  writes += 1;
                  assert.equal(options.headers, undefined);
                  repairedWrites.push({
                    fields: [...new URLSearchParams(r.request().postData())],
                    xhr: r.request().headers()["x-requested-with"],
                  });
                  return { ok: () => true, status: () => 200, html: "Saved" };
                }
                assert.equal(r.request().method(), "GET");
                if (r.request().url() === directoryUrl) directoryReloads += 1;
                return { ok: () => true, html: htmlResponse };
              },
              fulfill: ({ response }) => r.fulfill({ contentType: response.contentType ?? "text/html; charset=utf-8", body: response.html }),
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
          if (csrfCookie) await context.addCookies([{
            name: "XSRF-TOKEN", value: "fixture-private-cookie", domain: "app.displayr.com", path: "/", secure: true,
          }]);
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
    bootstrapReads: () => bootstrapReads,
    repairedWrites,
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
      window.fixtureSend(submittedForm);
      window.fixtureSend(submittedForm);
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
      window.fixtureSend(form);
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
      ajaxReady: true,
      bodyParsed: true,
      transport: "xhr",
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
      csrfCookieAttached: false,
      xhr: true,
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
  const ajaxForm = `${form({ bootstrap: true }).replace(' value="2981029" selected>Dummy 2 Corp</option>', ' value="7">Other</option>')}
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
        window.fixtureSend(form, fields, {'X-CSRF-Token':'fixture-private-token'});
      });
    </script>`;
  const f = fixture(directory(), ajaxForm, { attached: true, bootstrapDelay: 300, csrfCookie: true });
  assert.equal((await f.adapter.inspect(email)).status, "absent");
  for (const groupId of [undefined, "2981029"]) {
    const report = await f.adapter.inspectInvitationSubmission({ email, fullName: "Fixture viewer", groupId });
    assert.equal(report.stage, "captured", JSON.stringify(report));
    assert.equal(report.directoryStatus, "absent");
    assert.equal(report.bootstrapStatus, 200);
    assert.equal(report.ajaxReady, true);
    assert.equal(report.transport, "xhr");
    assert.equal(report.selectedGroupMatches, true);
    assert.equal(report.groupCount, groupId ? 1 : 0);
    assert.equal(report.duplicatesSafe, !groupId);
    assert.equal(report.xhr, true);
    assert.equal(report.csrfHeaderPresent, true);
    assert.equal(report.csrfCookiePresent, true);
    assert.equal(report.csrfCookieAttached, true);
    assert.doesNotMatch(JSON.stringify(report), /2981029|Dummy 2 Corp|fixture-private-token|fixture-private-cookie|@ecofocusworldwide/);
  }
  assert.equal(f.directoryReloads(), 0);
  assert.equal(f.bootstrapReads(), 2);
  assert.equal(f.postAttempts(), 4);
  assert.equal(f.writes(), 0);
});

test("an unexpected native invitation POST never spends a permit", async () => {
  const f = fixture(directory(), form({ native: true }));
  await assert.rejects(f.adapter.invite({ email, fullName: "Fixture viewer" }, async () =>
    assert.fail("Native POST must not be authorized"),
  ));
  assert.equal(f.postAttempts(), 1);
  assert.equal(f.writes(), 0);
  const report = await f.adapter.inspectInvitationSubmission({ email, fullName: "Fixture viewer" });
  assert.equal(report.transport, "document");
  assert.equal(report.xhr, false);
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

test("a repaired invitation requires the exact approved group before the one-use permit", async () => {
  const details = { email, fullName: "Fixture viewer", approvedGroupId: "2981029" };
  const changed = fixture(directory(), `${form()}<script>
    document.querySelector("form").addEventListener("submit", (event) => {
      event.preventDefault();
      const fields = new URLSearchParams(new FormData(event.currentTarget));
      fields.set("cboGroupMembership", "7");
      window.fixtureSend(event.currentTarget, fields);
    });
  </script>`, { attached: true });
  let changedPermits = 0;
  await assert.rejects(changed.adapter.invite(details, async () => { changedPermits += 1; return true; }));
  assert.equal(changedPermits, 0);
  assert.equal(changed.postAttempts(), 1);
  assert.equal(changed.writes(), 0);

  const repaired = fixture(directory(), form({ bootstrap: true }), { attached: true, bootstrapDelay: 100 });
  let permits = 0;
  await assert.rejects(repaired.adapter.invite(details, async () => { permits += 1; return false; }));
  assert.equal(permits, 1);
  assert.equal(repaired.writes(), 0);
  assert.deepEqual(await repaired.adapter.invite(details, async () => {
    permits += 1;
    assert.equal(repaired.writes(), 0);
    return true;
  }), { submitted: true });
  assert.equal(permits, 2);
  assert.equal(repaired.postAttempts(), 2);
  assert.equal(repaired.bootstrapReads(), 2);
  assert.equal(repaired.writes(), 1);
  assert.equal(repaired.repairedWrites[0].xhr, "XMLHttpRequest");
  const fields = new URLSearchParams(repaired.repairedWrites[0].fields);
  assert.deepEqual(fields.getAll("cboGroupMembership"), ["2981029"]);
  assert.deepEqual(fields.getAll("company_id"), ["984256"]);
  assert.deepEqual(fields.getAll("txtEmail"), [email]);
  assert.deepEqual(fields.getAll("duplicates_ok"), ["false"]);
});
