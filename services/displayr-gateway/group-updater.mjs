import { inspectCompanyDirectory } from "./account-directory.mjs";
const origin = "https://app.displayr.com";
const privileged = new Set(["2886362", "2886363", "2886364"]);

function requestTransport(request) {
  if (request.isNavigationRequest()) return "document";
  const type = request.resourceType();
  return type === "xhr" || type === "fetch" ? type : "other";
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
    try {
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
      let permittedPost = null,
        submitted = false;
      await context.route("**/*", (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (
          request.method() === "POST" &&
          request.url() === permittedPost &&
          !submitted
        ) {
          submitted = true;
          submissionDiagnostic.exactPostObserved = true;
          submissionDiagnostic.transport = requestTransport(request);
          return route.continue();
        }
        if (request.method() === "POST" && url.origin === origin) {
          if (url.href === `${origin}/User/CurrentUserInfo?company_id=${companyId}`) {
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
      const page = await context.newPage();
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
      stage = "edit_page";
      await page.goto(editUrl, { waitUntil: "domcontentloaded" });
      stage = "edit_form";
      const before = await readViewerGroupForm(page, { companyId, email });
      if (
        !before ||
        before.selected.some((id) => privileged.has(id)) ||
        groupIds.some(
          (id) =>
            before.options.filter(
              (o) =>
                o.id === id &&
                !/^(Administrators|Create\/Edit Documents|View Documents)$/i.test(
                  o.label,
                ),
            ).length !== 1,
        )
      )
        throw new Error("Unexpected viewer form");
      if (
        JSON.stringify([...before.selected].sort()) !==
        JSON.stringify([...groupIds].sort())
      ) {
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
      const after = await readViewerGroupForm(page, { companyId, email });
      if (!after) throw new Error("Readback unavailable");
      return after.selected;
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
