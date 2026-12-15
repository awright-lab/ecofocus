import { inspectCompanyDirectory } from "./account-directory.mjs";
import { prepareDisplayrInvitation } from "./invitation-form.mjs";
const origin = "https://app.displayr.com";
const isInvitationRequest = (request) =>
  request.method() === "POST" && request.url() === origin + "/User/AjaxNewUser";
const csrfName = /[cx]srf|anti.?forgery|verificationtoken/i;

async function inspectInvitationRequest(request, { companyId, email }) {
  const headers = request.headers();
  const contentType = headers["content-type"] ?? "";
  const mediaType = contentType.split(";")[0].trim().toLowerCase();
  let encoding = "other";
  if (mediaType === "application/x-www-form-urlencoded") encoding = "form";
  if (mediaType === "multipart/form-data") encoding = "multipart";
  if (mediaType === "application/json") encoding = "json";

  const body = request.postDataBuffer();
  const fields = body && body.length <= 16_384 && ["form", "multipart"].includes(encoding)
    ? await new Request(request.url(), {
      method: "POST",
      headers: { "content-type": contentType },
      body,
    }).formData().catch(() => null)
    : null;
  const hasValue = (name) =>
    fields?.getAll(name).some((value) => typeof value === "string" && value.trim()) ?? false;
  const matches = (name, expected) => {
    const values = fields?.getAll(name) ?? [];
    return values.length === 1 && values[0] === expected;
  };

  return {
    encoding,
    bodyParsed: fields !== null,
    companyMatches: matches("company_id", companyId),
    emailMatches: matches("txtEmail", email),
    namePresent: hasValue("txtName"),
    userTypePresent: hasValue("cboUserType"),
    groupFieldPresent: fields?.has("cboGroupMembership") ?? false,
    groupCount: fields?.getAll("cboGroupMembership").filter((value) => typeof value === "string" && value.trim()).length ?? 0,
    csrfFieldPresent: fields ? Array.from(fields.keys()).some((key) => csrfName.test(key) && hasValue(key)) : false,
    csrfHeaderPresent: Object.keys(headers).some((name) => csrfName.test(name) && Boolean(headers[name])),
    xhr: headers["x-requested-with"]?.toLowerCase() === "xmlhttprequest",
  };
}
export function createProvisioningBrowser({
  chromium,
  authenticateAdmin,
  companyId,
  executablePath,
}) {
  async function withAdmin(action) {
    const cookies = await authenticateAdmin();
    let browser;
    try {
      browser = await chromium.launch({
        headless: true,
        ...(executablePath ? { executablePath } : {}),
      });
      const context = await browser.newContext({ serviceWorkers: "block" });
      await context.addCookies(
        cookies.map((c) => ({
          ...c,
          expires: c.expires ? c.expires / 1000 : -1,
        })),
      );
      let invitation;
      let attempted = false;
      const submission = { request: null, forwardFailed: false, networkFailure: null };
      await context.route("**/*", async (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (invitation && !attempted && isInvitationRequest(req)) {
          attempted = true;
          if (invitation.inspect) {
            try {
              return await invitation.inspect(req);
            } finally {
              await route.abort().catch(() => {});
            }
          }
          const allowed = await invitation.authorize().catch(() => false);
          if (!allowed) {
            invitation.observe(null);
            return route.abort();
          }
          submission.request = req;
          invitation.observe(req);
          try {
            return await route.continue();
          } catch {
            submission.forwardFailed = true;
            return route.abort().catch(() => {});
          }
        }
        if (
          !["GET", "HEAD"].includes(req.method()) ||
          url.protocol !== "https:" ||
          /delete|remove|resetpassword|logout/i.test(url.pathname) ||
          (req.isNavigationRequest() && url.origin !== origin)
        )
          return route.abort();
        return route.continue();
      });
      const page = await context.newPage();
      page.on("requestfailed", (request) => {
        if (request !== submission.request) return;
        const failure = request.failure()?.errorText;
        submission.networkFailure = /^net::ERR_[A-Z0-9_]{1,64}$/.test(failure ?? "")
          ? failure
          : "browser_request_failed";
      });
      page.setDefaultTimeout(12000);
      return await action(page, (handlers) => {
        invitation = handlers;
      }, submission);
    } catch {
      throw Error("Displayr provisioning browser unavailable");
    } finally {
      await browser?.close().catch(() => {});
    }
  }
  async function openInvitationForm(page) {
    const formUrl = `${origin}/User?company_id=${companyId}`;
    const response = await page.goto(formUrl, {
      waitUntil: "domcontentloaded",
    });
    const landing = new URL(page.url());
    const companyIds = landing.searchParams.getAll("company_id");
    if (
      !response?.ok() || landing.origin !== origin || landing.pathname !== "/User" ||
      companyIds.length !== 1 || companyIds[0] !== companyId
    ) {
      throw Error("Invitation form unavailable");
    }
    await page.locator("#btnSave").waitFor({ state: "visible" });
  }

  function prepareInvitation(page, { email, fullName }) {
    return prepareDisplayrInvitation(page, {
      companyId,
      email,
      fullName,
      groups: [],
      notes: "Managed EcoFocus portal viewer",
    });
  }

  return {
    inspect: (email) =>
      withAdmin((page) => inspectCompanyDirectory(page, { companyId, email })),
    async inspectInvitationSubmission(details) {
      const report = { stage: "administrator_browser" };
      try {
        return await withAdmin(async (page, arm) => {
          report.stage = "directory";
          const { status } = await inspectCompanyDirectory(page, {
            companyId,
            email: details.email,
          });
          report.directoryStatus = status;
          if (status !== "absent") return report;

          report.stage = "open_form";
          await openInvitationForm(page);
          const group = await page.locator("#cboGroupMembershipSelect").evaluate((select) => ({
            groupRequired: select.required,
            initialGroupCount: select.selectedOptions.length,
          }));
          Object.assign(report, group);
          report.csrfCookiePresent = (await page.context().cookies(origin + "/User/AjaxNewUser"))
            .some((cookie) => csrfName.test(cookie.name));

          report.stage = "prepare_form";
          await prepareInvitation(page, details);
          report.stage = "form_snapshot";
          const snapshot = await page.locator("#txtEmail").evaluate((input, expected) => {
            const fields = new FormData(input.form);
            const hasValue = (name) => fields.getAll(name)
              .some((value) => typeof value === "string" && value.trim());
            const matches = (name, value) => {
              const values = fields.getAll(name);
              return values.length === 1 && values[0] === value;
            };
            return {
              companyMatches: matches("company_id", expected.companyId),
              emailMatches: matches("txtEmail", expected.email),
              namePresent: hasValue("txtName"),
              userTypePresent: hasValue("cboUserType"),
              groupFieldPresent: fields.has("cboGroupMembership"),
              groupCount: fields.getAll("cboGroupMembership").length,
              csrfFieldPresent: Array.from(fields.keys()).some(
                (key) => /[cx]srf|anti.?forgery|verificationtoken/i.test(key) && hasValue(key),
              ),
            };
          }, { companyId, email: details.email });
          Object.assign(report, snapshot);

          report.stage = "save_capture";
          const captured = Promise.withResolvers();
          // This branch always aborts the invitation POST at the browser boundary.
          arm({
            inspect: async (request) => captured.resolve(await inspectInvitationRequest(
              request, { companyId, email: details.email },
            ).catch(() => null)),
          });
          const [request] = await Promise.allSettled([
            page.waitForRequest(isInvitationRequest),
            page.locator("#btnSave").click({ noWaitAfter: true }),
          ]);
          if (request.status === "rejected") return report;
          let timer;
          const deadline = new Promise((resolve) => {
            timer = setTimeout(() => resolve(null), 2500);
            timer.unref();
          });
          try {
            const shape = await Promise.race([captured.promise, deadline]);
            return shape ? { ...report, ...shape, stage: "captured" } : report;
          } finally {
            clearTimeout(timer);
          }
        });
      } catch {
        return report;
      }
    },
    invite: ({ email, fullName }, authorizeSubmission) =>
      withAdmin(async (page, arm, submission) => {
        // Recheck just before creation; never reuse a stale absent result.
        const account = await inspectCompanyDirectory(page, {
          companyId,
          email,
        });
        if (account.status !== "absent")
          throw Error("Existing or unknown identity");
        await openInvitationForm(page);
        await prepareInvitation(page, { email, fullName });
        // Start with zero report groups. Permission sync grants only current assignments
        // after successful activation and independent credential verification.
        const attempt = Promise.withResolvers();
        const outcome = attempt.promise.then(
          (response) => ({ response }),
          (error) => ({ error }),
        );
        arm({
          authorize: authorizeSubmission,
          observe: (request) => {
            // The portal's authorization round trips precede Displayr's response window.
            attempt.resolve(request
              ? page.waitForResponse((response) => response.request() === request)
              : null);
          },
        });
        const [request, click] = await Promise.allSettled([
          page.waitForRequest(isInvitationRequest),
          page.locator("#btnSave").click({ noWaitAfter: true }),
        ]);
        if (request.status === "rejected") throw Error("Invitation request unavailable");
        const { response, error } = await outcome;
        if (!response) {
          if (submission.request) {
            console.warn("[displayr-provisioning] invitation submission failed", {
              stage: "response_wait",
              responseTimedOut: error?.name === "TimeoutError",
              saveTimedOut: click.status === "rejected" && click.reason?.name === "TimeoutError",
              forwardFailed: submission.forwardFailed,
              networkFailure: submission.networkFailure,
            });
          }
          throw Error("Invitation response unavailable");
        }
        const status = response.status();
        if (status < 200 || status >= 300) {
          console.warn("[displayr-provisioning] invitation submission failed", {
            stage: "http_response",
            status,
          });
          throw Error("Invitation submission failed");
        }
        // The mailbox and directory confirm account creation independently.
        console.info("[displayr-provisioning] invitation HTTP response received", { status });
        return { submitted: true };
      }),
  };
}
