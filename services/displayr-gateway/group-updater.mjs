import { companyDirectoryUrl, inspectCompanyDirectory } from "./account-directory.mjs";
import { waitForAdministerUserAjax } from "./invitation-form.mjs";
const origin = "https://app.displayr.com";
const privileged = new Set(["2886362", "2886363", "2886364"]);

function requestTransport(request) {
  if (request.isNavigationRequest()) return "document";
  const type = request.resourceType();
  return type === "xhr" || type === "fetch" ? type : "other";
}

function canonicalUrl(value) {
  const url = new URL(value);
  url.searchParams.sort();
  return url.href;
}
// Uses the account's actual edit form, not an invented administration API.
// A changed form or ambiguous identity stops the job before submission.
export async function readViewerGroupForm(page, { companyId, email }) {
  return page.evaluate(
    ({ companyId, email, origin }) => {
      const emailField = document.querySelector("#txtEmail");
      const company = document.querySelector("#txtCompanyID");
      const groups = document.querySelector("#cboGroupMembershipSelect");
      const form = emailField?.form;
      if (
        !form ||
        emailField.value.trim().toLowerCase() !== email.toLowerCase() ||
        company?.value !== companyId ||
        company.form !== form ||
        groups?.form !== form ||
        !groups.multiple ||
        groups.disabled ||
        form.method.toUpperCase() !== "POST" ||
        form.querySelector('input[type="password"]')
      )
        return null;
      const action = new URL(form.action);
      if (
        action.origin !== origin ||
        !/^\/User\/[A-Za-z]+$/.test(action.pathname) ||
        /new|create|delete|reset|invite/i.test(action.pathname) ||
        action.search ||
        action.hash
      )
        return null;
      if ([...form.querySelectorAll("[formaction],[formmethod]")].length)
        return null;
      return {
        action: action.href,
        ajaxForm: form.id === "administer-user-form",
        selected: [...groups.selectedOptions].map((o) => o.value),
        options: [...groups.options]
          .filter((o) => !o.disabled)
          .map((o) => ({ id: o.value, label: o.textContent.trim() })),
      };
    },
    { companyId, email, origin },
  );
}
export function createGroupUpdater({
  chromium,
  authenticateAdmin,
  withCompanySession,
  companyId,
  executablePath,
}) {
  if (!/^[1-9][0-9]{0,15}$/.test(companyId))
    throw new Error("Displayr company ID required");
  return async ({ email, groupIds, displayrUserId }) => {
    if (
      displayrUserId !== undefined &&
      (typeof displayrUserId !== "string" ||
        !/^[1-9][0-9]{0,15}$/.test(displayrUserId))
    )
      throw new Error("Invalid Displayr viewer ID");
    if (
      !Array.isArray(groupIds) ||
      groupIds.some(
        (id) => !/^[1-9][0-9]{0,15}$/.test(id) || privileged.has(id),
      )
    )
      throw new Error("Invalid viewing groups");
    let browser;
    let stage = "administrator_login";
    const submissionDiagnostic = {
      exactPostObserved: false,
      otherEditPostBlocked: false,
      bootstrapBlocked: false,
    };
    const synchronize = async (page, context, attached) => {
      let permittedPost = null,
        submitted = false;
      let requireAjax = false;
      let expectedEditUrl;
      let pendingEditNavigation = false;
      let bootstrapDocument = null;
      const bootstrapUrl = `${origin}/User/CurrentUserInfo?company_id=${companyId}`;
      const isEditUrl = (value) => expectedEditUrl !== undefined && canonicalUrl(value) === expectedEditUrl;
      const isMainFrame = (request) => {
        try {
          return request.frame() === page.mainFrame();
        } catch {
          return false;
        }
      };
      if (attached) {
        page.on("framenavigated", (frame) => {
          if (frame !== page.mainFrame()) return;
          bootstrapDocument = pendingEditNavigation && isEditUrl(frame.url()) ? { used: false } : null;
          pendingEditNavigation = false;
        });
        await context.routeWebSocket("**/*", (socket) => socket.close());
      }
      await context.route("**/*", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (attached && request.isNavigationRequest() && isMainFrame(request)) {
          pendingEditNavigation = request.method() === "GET" && isEditUrl(url.href);
          bootstrapDocument = null;
        }
        if (
          request.method() === "POST" &&
          request.url() === permittedPost &&
          !submitted
        ) {
          if (!isEditUrl(page.url()) || !isMainFrame(request) ||
              (requireAjax && !["xhr", "fetch"].includes(requestTransport(request)))) {
            submissionDiagnostic.blockedTransport = requestTransport(request);
            return route.abort();
          }
          submitted = true;
          submissionDiagnostic.exactPostObserved = true;
          submissionDiagnostic.transport = requestTransport(request);
          return route.continue();
        }
        if (request.method() === "POST" && url.origin === origin) {
          if (url.href === bootstrapUrl) {
            const document = bootstrapDocument;
            if (document && !document.used && isEditUrl(page.url()) && isMainFrame(request) &&
                !request.isNavigationRequest() && ["xhr", "fetch"].includes(request.resourceType()) &&
                !request.postDataBuffer()?.length) {
              document.used = true;
              try {
                const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 12000 });
                if (response.ok() && /^application\/json\s*(?:;|$)/i.test(response.headers()["content-type"] ?? "")) {
                  await response.json();
                  if (bootstrapDocument === document && isEditUrl(page.url())) return await route.fulfill({ response });
                }
              } catch {
                // Authentication and response values stay in this browser session.
              }
            }
            submissionDiagnostic.bootstrapBlocked = true;
          } else if (stage === "group_submission" && request.url() !== permittedPost &&
              /^\/User(?:\/[A-Za-z]+)?$/i.test(url.pathname) && !submissionDiagnostic.otherEditPostBlocked) {
            submissionDiagnostic.otherEditPostBlocked = true;
            submissionDiagnostic.blockedTransport = requestTransport(request);
          }
        }
        if (
          !["GET", "HEAD"].includes(request.method()) ||
          url.protocol !== "https:" ||
          /delete|remove|resetpassword|logout/i.test(url.pathname) ||
          (request.isNavigationRequest() && url.origin !== origin)
        )
          return route.abort();
        return route.continue();
      });
      page.setDefaultTimeout(12_000);
      let editUrl;
      if (displayrUserId) {
        const target = new URL("/User", origin);
        target.searchParams.set("user_id", displayrUserId);
        target.searchParams.set("company_id", companyId);
        editUrl = target.href;
      } else {
        stage = "viewer_lookup";
        const account = await inspectCompanyDirectory(page, {
          companyId,
          email,
        });
        editUrl = account.status === "active" ? account.editUrl : null;
        if (!editUrl) throw new Error("Unique existing viewer required");
      }
      expectedEditUrl = canonicalUrl(editUrl);
      const readForm = async () => {
        if (attached) {
          if (!isEditUrl(page.url())) return null;
          await page.waitForFunction(() => document.querySelector("#txtEmail") &&
            document.querySelector("#txtCompanyID") && document.querySelector("#cboGroupMembershipSelect")?.options?.length,
          undefined, { timeout: 3000 }).catch(() => {});
          if (!isEditUrl(page.url())) return null;
        }
        return readViewerGroupForm(page, { companyId, email });
      };
      const validateForm = async () => {
        const form = await readForm();
        if (!form || form.selected.some((id) => privileged.has(id)) || groupIds.some((id) =>
          form.options.filter((option) => option.id === id &&
            !/^(Administrators|Create\/Edit Documents|View Documents)$/i.test(option.label)).length !== 1)) {
          throw new Error("Unexpected viewer form");
        }
        return form;
      };
      const targetGroups = JSON.stringify([...groupIds].sort());
      const groupsDiffer = (form) => JSON.stringify([...form.selected].sort()) !== targetGroups;
      stage = "edit_page";
      await page.goto(editUrl, { waitUntil: "domcontentloaded" });
      stage = "edit_form";
      let before = await validateForm();
      submissionDiagnostic.knownAjaxForm = before.ajaxForm;
      requireAjax = attached && before.ajaxForm;
      if (requireAjax && groupsDiffer(before)) {
        stage = "group_submission";
        submissionDiagnostic.ajaxInitialized = false;
        await waitForAdministerUserAjax(page);
        before = await validateForm();
        if (!before.ajaxForm) throw new Error("Viewer form changed");
        submissionDiagnostic.ajaxInitialized = true;
      }
      if (groupsDiffer(before)) {
        stage = "group_submission";
        // Native selection avoids invoking change handlers before the write guard.
        await page
          .locator("#cboGroupMembershipSelect")
          .evaluate((select, ids) => {
            for (const option of select.options)
              option.selected = ids.includes(option.value);
          }, groupIds);
        const save = page.getByRole("button", { name: "Save", exact: true });
        const saveShape = await save.evaluateAll((buttons) => ({
          saveCount: Math.min(buttons.length, 2),
          ...(buttons.length === 1 ? {
            saveDisabled: buttons[0].matches(":disabled") || !!buttons[0].closest('[aria-disabled="true"]'),
          } : {}),
        })).catch(() => null);
        if (saveShape) Object.assign(submissionDiagnostic, saveShape);
        permittedPost = before.action;
        try {
          const [response] = await Promise.all([
            page.waitForResponse((result) => {
              if (result.url() !== before.action || result.request().method() !== "POST") return false;
              submissionDiagnostic.responseStatus = result.status();
              return true;
            }).catch((error) => {
              submissionDiagnostic.responseTimedOut = error?.name === "TimeoutError";
              throw error;
            }),
            save.click().then(() => {
              submissionDiagnostic.clickFailed = false;
            }, (error) => {
              submissionDiagnostic.clickFailed = true;
              throw error;
            }),
          ]);
          if (!submitted || response.status() >= 400)
            throw new Error("Group update failed");
        } finally {
          permittedPost = null;
        }
      }
      stage = "group_readback";
      await page.goto(editUrl, { waitUntil: "domcontentloaded" });
      const after = await readForm();
      if (!after) throw new Error("Readback unavailable");
      return after.selected;
    };
    try {
      if (withCompanySession) {
        return await withCompanySession(async ({ page, context, companyId: authenticatedCompanyId }) => {
          if (authenticatedCompanyId !== companyId || page.url() !== companyDirectoryUrl(companyId) ||
              page.context() !== context || context.pages().length !== 1 || context.serviceWorkers().length)
            throw new Error("Unverified Displayr company session");
          stage = "browser_setup";
          return synchronize(page, context, true);
        });
      }
      const cookies = await authenticateAdmin();
      stage = "browser_setup";
      browser = await chromium.launch({
        headless: true,
        ...(executablePath ? { executablePath } : {}),
      });
      const context = await browser.newContext({ serviceWorkers: "block" });
      await context.addCookies(
        cookies.map((cookie) => ({
          ...cookie,
          expires: cookie.expires ? cookie.expires / 1000 : -1,
        })),
      );
      return await synchronize(await context.newPage(), context, false);
    } catch {
      const failure = new Error("Displayr group synchronization failed");
      failure.permissionStage = stage;
      if (stage === "group_submission") failure.submissionDiagnostic = { ...submissionDiagnostic };
      console.warn("[displayr-permissions] group update failed", {
        stage,
        ...(failure.submissionDiagnostic ? { submissionDiagnostic: failure.submissionDiagnostic } : {}),
      });
      throw failure;
    } finally {
      if (browser) await browser.close().catch(() => {});
    }
  };
}
