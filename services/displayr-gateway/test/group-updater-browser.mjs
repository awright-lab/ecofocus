import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createGroupUpdater } from "../group-updater.mjs";
const executablePath = process.env.TEST_CHROME_PATH;
const origin = "https://app.displayr.com";
const bootstrapPath = "/User/CurrentUserInfo?company_id=984256";
async function fixture(options = {}) {
  let selected = options.selected || ["7"];
  let writes = 0;
  let closed = false;
  const writeTransports = [];
  const bootstrapForwards = [];
  const fakeChromium = {
    launch: async (launchOptions) => {
      const browser = await chromium.launch(launchOptions);
      const createContext = browser.newContext.bind(browser);
      browser.newContext = async (opts) => {
        const context = await createContext(opts);
        if (options.disabledSave || options.otherEditPost || options.ajaxNative) {
          const newPage = context.newPage.bind(context);
          context.newPage = async () => {
            const page = await newPage();
            const waitForResponse = page.waitForResponse.bind(page);
            page.waitForResponse = (predicate) => waitForResponse(predicate, { timeout: options.disabledSave ? 150 : 1000 });
            return page;
          };
        }
        const installRoute = context.route.bind(context);
        // Fulfill allowed requests locally after applying the adapter's guard.
        context.route = async (pattern, guard) =>
          installRoute(pattern, async (route) => {
            const next = {
              request: () => route.request(),
              abort: () => route.abort(),
              fetch: async (fetchOptions) => {
                const request = route.request();
                assert.equal(request.url(), origin + bootstrapPath);
                assert.equal(request.method(), "POST");
                assert.equal(request.frame(), request.frame().page().mainFrame());
                assert.ok(!request.postDataBuffer()?.length);
                assert.deepEqual(fetchOptions, { maxRedirects: 0, maxRetries: 0, timeout: 12000 });
                bootstrapForwards.push(request.frame().url());
                return {
                  ok: () => true,
                  headers: () => ({ "content-type": "application/json" }),
                  json: async () => JSON.parse(options.invalidBootstrap ? "not-json" : "{}"),
                };
              },
              fulfill: ({ response }) => route.fulfill({ status: 200, contentType: response.headers()["content-type"], body: "{}" }),
              continue: async () => {
                const request = route.request();
                const url = new URL(request.url());
                if (url.pathname === "/MyAccount" && options.noAccountList)
                  throw new Error("Account list must not be used");
                if (url.pathname === "/MyAccount")
                  return route.fulfill({
                    contentType: "text/html",
                    body: '<table><tr><td><a href="/User?company_id=984256&user_id=9">Viewer</a></td><td>viewer@example.org</td></tr></table>',
                  });
                if (url.pathname === "/bootstrap-fixture-frame") {
                  return route.fulfill({ contentType: "text/html", body: `<script>
                    fetch('${bootstrapPath}', {method:'POST'}).finally(() => parent.postMessage('frame-done', location.origin)).catch(() => {});
                  </script>` });
                }
                if (request.method() === "POST") {
                  writes++;
                  writeTransports.push(request.resourceType());
                  const body = new URLSearchParams(request.postData());
                  assert.equal(body.get("csrf"), "fixture-csrf");
                  assert.equal(body.get("txtEmail"), "viewer@example.org");
                  if (options.postStatus) return route.fulfill({ status: options.postStatus });
                  if (!options.ignoreWrite)
                    selected = body.getAll("cboGroupMembership");
                  return route.fulfill({
                    status: 303,
                    headers: { location: "/User?company_id=984256&user_id=9" },
                  });
                }
                const otherEditPost = options.otherEditPost ? `<script>
                  fetch('/User/CurrentUserInfo?company_id=984256', { method: 'POST' }).catch(() => {});
                  document.querySelector('form').addEventListener('submit', (event) => {
                    event.preventDefault();
                    const request = new XMLHttpRequest();
                    request.open('POST', '/User/AjaxUpdateUser');
                    request.send();
                  });
                </script>` : "";
                const bootstrapProbe = options.bootstrapProbe ? `<script>
                  (async () => {
                    const request = (url, extra) => fetch(url, { method: 'POST', ...extra }).catch(() => null);
                    const frame = document.createElement('iframe');
                    frame.src = '/bootstrap-fixture-frame';
                    const frameDone = new Promise((resolve) => window.addEventListener('message', (event) => {
                      if (event.source === frame.contentWindow && event.data === 'frame-done') resolve();
                    }));
                    document.body.append(frame);
                    await Promise.all([
                      request('${bootstrapPath}', { body: 'wrong' }),
                      request('/User/CurrentUserInfo?company_id=999'),
                      frameDone,
                    ]);
                    const result = await request('${bootstrapPath}');
                    if (!result?.ok) return;
                    await request('${bootstrapPath}');
                    const template = document.querySelector('template');
                    template.replaceWith(template.content);
                  })();
                </script>` : "";
                const ajax = options.ajax || options.ajaxNative ? `<script>
                  const form = document.querySelector('#administer-user-form');
                  const submit = (event) => {
                    event.preventDefault();
                    const request = new XMLHttpRequest();
                    request.open('POST', form.action);
                    request.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
                    request.send(new URLSearchParams(new FormData(form)).toString());
                  };
                  const click = () => {};
                  setTimeout(() => {
                    if (${Boolean(options.ajax)}) form.addEventListener('submit', submit);
                    window.jQuery = { _data: () => ({
                      submit: [{ namespace: 'form-plugin', handler: submit }],
                      click: [{ namespace: 'form-plugin', handler: click }],
                    }) };
                  }, 150);
                </script>` : "";
                const groups = `<select id="cboGroupMembershipSelect" name="cboGroupMembership" multiple>${["7", "8", "2886364"].map((id) => `<option value="${id}" ${selected.includes(id) ? "selected" : ""}>${id === "2886364" ? "Administrators" : id}</option>`).join("")}</select>`;
                return route.fulfill({
                  contentType: "text/html",
                  body: `<form${ajax ? ' id="administer-user-form"' : ""} method="POST" action="${options.action || "/User/AjaxEditUser"}"><input id="txtEmail" name="txtEmail" value="${options.wrongEmail ? "other@example.org" : "viewer@example.org"}"><input id="txtCompanyID" name="company_id" type="hidden" value="984256"><input name="csrf" type="hidden" value="fixture-csrf">${options.bootstrapProbe ? `<template>${groups}</template>` : groups}<button${options.disabledSave ? " disabled" : ""}>Save</button></form>${otherEditPost}${bootstrapProbe}${ajax}`,
                });
              },
            };
            await guard(next);
          });
        return context;
      };
      const close = browser.close.bind(browser);
      browser.close = async () => {
        closed = true;
        await close();
      };
      return browser;
    },
  };
  const update = createGroupUpdater({
    chromium: fakeChromium,
    authenticateAdmin: async () => {
      assert(!options.attached, "Attached requests must use the verified Company session");
      return [];
    },
    withCompanySession: options.attached ? async (action) => {
      const browser = await fakeChromium.launch({ headless: true, executablePath });
      try {
        const context = await browser.newContext({ serviceWorkers: "block" });
        await context.route("**/*", (route) => route.continue());
        const page = await context.newPage();
        await page.goto(`${origin}/MyAccount?company_id=984256&tab=company`);
        await context.unroute("**/*");
        return await action({ page, context, companyId: "984256" });
      } finally {
        await browser.close();
      }
    } : undefined,
    companyId: "984256",
    executablePath,
  });
  return {
    update,
    writeTransports,
    bootstrapForwards,
    get writes() {
      return writes;
    },
    get closed() {
      return closed;
    },
  };
}
test("existing viewer groups are replaced, then independently read back; zero groups revokes access", async () => {
  for (const target of [["7", "8"], []]) {
    const f = await fixture();
    assert.deepEqual(
      (
        await f.update({ email: "viewer@example.org", groupIds: target })
      ).sort(),
      target,
    );
    assert.equal(f.writes, 1);
    assert.equal(f.closed, true);
  }
});
test("identity substitution, create actions and privileged viewers stop before any write", async () => {
  for (const options of [
    { wrongEmail: true },
    { action: "/User/AjaxNewUser" },
    { selected: ["2886364"] },
  ]) {
    const f = await fixture(options);
    await assert.rejects(
      f.update({ email: "viewer@example.org", groupIds: ["8"] }),
    );
    assert.equal(f.writes, 0);
    assert(f.closed);
  }
});
test("readback exposes failed upstream persistence rather than reporting submitted values", async () => {
  const f = await fixture({ ignoreWrite: true });
  assert.deepEqual(
    await f.update({ email: "viewer@example.org", groupIds: ["8"] }),
    ["7"],
  );
  assert.equal(f.writes, 1);
});

test("a disabled Save reports the response timeout without an unhandled rejection", async () => {
  const f = await fixture({ disabledSave: true });
  await assert.rejects(
    f.update({ email: "viewer@example.org", groupIds: ["8"] }),
    (error) => {
      assert.equal(error.permissionStage, "group_submission");
      assert.equal(error.submissionDiagnostic.saveCount, 1);
      assert.equal(error.submissionDiagnostic.saveDisabled, true);
      assert.equal(error.submissionDiagnostic.exactPostObserved, false);
      assert.equal(error.submissionDiagnostic.responseTimedOut, true);
      return true;
    },
  );
  assert.equal(f.writes, 0);
  assert.equal(f.closed, true);
});

test("submission diagnostics distinguish a blocked XHR and bootstrap from an admitted native POST", async () => {
  const blocked = await fixture({ otherEditPost: true });
  await assert.rejects(blocked.update({ email: "viewer@example.org", groupIds: ["8"] }), (error) => {
    assert.equal(error.permissionStage, "group_submission");
    assert.deepEqual(error.submissionDiagnostic, {
      exactPostObserved: false,
      otherEditPostBlocked: true,
      bootstrapBlocked: true,
      blockedTransport: "xhr",
      knownAjaxForm: false,
      saveCount: 1,
      saveDisabled: false,
      clickFailed: false,
      responseTimedOut: true,
    });
    return true;
  });
  assert.equal(blocked.writes, 0);

  const rejected = await fixture({ postStatus: 400 });
  await assert.rejects(rejected.update({ email: "viewer@example.org", groupIds: ["8"] }), (error) => {
    assert.equal(error.permissionStage, "group_submission");
    assert.equal(error.submissionDiagnostic.exactPostObserved, true);
    assert.equal(error.submissionDiagnostic.transport, "document");
    assert.equal(error.submissionDiagnostic.responseStatus, 400);
    return true;
  });
  assert.equal(rejected.writes, 1);
});

test("attached edit pages allow one validated bootstrap per navigation while blocking body, company and frame substitutions", async () => {
  const input = { email: "viewer@example.org", displayrUserId: "9", groupIds: ["7"] };
  const attached = await fixture({ attached: true, bootstrapProbe: true });
  assert.deepEqual(await attached.update(input), ["7"]);
  assert.deepEqual(attached.bootstrapForwards, Array(2).fill(`${origin}/User?user_id=9&company_id=984256`));
  assert.equal(attached.writes, 0);

  const malformed = await fixture({ attached: true, bootstrapProbe: true, invalidBootstrap: true });
  await assert.rejects(malformed.update(input), { permissionStage: "edit_form" });
  assert.equal(malformed.bootstrapForwards.length, 1);
  assert.equal(malformed.writes, 0);
});

test("attached edits wait for an observed AJAX form and only allow native Save on other forms", async () => {
  const input = { email: "viewer@example.org", displayrUserId: "9", groupIds: ["8"] };
  const xhr = await fixture({ attached: true, ajax: true });
  assert.deepEqual(await xhr.update(input), ["8"]);
  assert.deepEqual(xhr.writeTransports, ["xhr"]);

  const ajaxNative = await fixture({ attached: true, ajaxNative: true });
  await assert.rejects(ajaxNative.update(input), (error) => {
    assert.equal(error.permissionStage, "group_submission");
    assert.equal(error.submissionDiagnostic.exactPostObserved, false);
    assert.equal(error.submissionDiagnostic.blockedTransport, "document");
    assert.equal(error.submissionDiagnostic.knownAjaxForm, true);
    assert.equal(error.submissionDiagnostic.ajaxInitialized, true);
    return true;
  });
  assert.equal(ajaxNative.writes, 0);

  const native = await fixture({ attached: true });
  assert.deepEqual(await native.update(input), ["8"]);
  assert.deepEqual(native.writeTransports, ["document"]);
});

test("explicit viewer ID bypasses account lookup but still rejects a different identity", async () => {
  for (const wrongEmail of [false, true]) {
    const f = await fixture({ noAccountList: true, wrongEmail });
    const result = f.update({
      email: "viewer@example.org",
      displayrUserId: "9",
      groupIds: ["8"],
    });
    if (wrongEmail) {
      await assert.rejects(result);
      assert.equal(f.writes, 0);
    } else {
      assert.deepEqual(await result, ["8"]);
      assert.equal(f.writes, 1);
    }
  }
});
