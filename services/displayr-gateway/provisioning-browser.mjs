import { companyDirectoryUrl, inspectCompanyDirectory } from "./account-directory.mjs";
import { prepareDisplayrInvitation } from "./invitation-form.mjs";
const origin = "https://app.displayr.com";
const isInvitationRequest = (request) =>
  request.method() === "POST" && request.url() === origin + "/User/AjaxNewUser";
const csrfName = /[cx]srf|anti.?forgery|verificationtoken/i;
const ajaxMarker = (headers) => headers["x-requested-with"]?.toLowerCase() === "xmlhttprequest";
const staticOrigins = new Set([origin, "https://static-assets.prod.displayr.com", "https://displayr-app-image.displayr.com", "https://widget-cdn.displayr.com"]);
const staticTypes = new Map([
  ["script", /\.(?:js|mjs)$/i],
  ["stylesheet", /\.css$/i],
  ["font", /\.(?:woff2?|ttf|otf)$/i],
  ["image", /\.(?:svg|png|jpe?g|gif|webp|avif|ico)$/i],
]);

function isStaticRead(request, url) {
  const type = request.resourceType();
  const bundle = ["script", "stylesheet"].includes(type) && /^\/(?:bundles(?:\/[a-z0-9_-]+)+|content\/css)$/i.test(url.pathname);
  return request.method() === "GET" && staticOrigins.has(url.origin) && !url.username && !url.password &&
    (bundle || staticTypes.get(type)?.test(url.pathname)) && /^\/[a-z0-9_./@-]{1,320}$/i.test(url.pathname) &&
    [...url.searchParams].every(([key, value]) => /^(?:v|ver|version|hash|rev|cache|cachebust|t|ts|cb|_)$/i.test(key) && /^[a-z0-9_.-]{1,128}$/i.test(value));
}

async function inspectInvitationRequest(request, { companyId, email, groupId }) {
  const type = request.resourceType();
  const transport = request.isNavigationRequest() ? "document" : ["xhr", "fetch"].includes(type) ? type : "other";
  let timer;
  const completeHeaders = await Promise.race([
    request.allHeaders().catch(() => null),
    new Promise((resolve) => { timer = setTimeout(() => resolve(null), 500); }),
  ]).finally(() => clearTimeout(timer));
  const headers = completeHeaders ?? request.headers();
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
  const singleValuePresent = (name) => fields?.getAll(name).length === 1 && hasValue(name);
  const selectedGroups = fields?.getAll("cboGroupMembership") ?? [];
  const duplicates = fields?.getAll("duplicates_ok") ?? [];

  return {
    encoding,
    transport,
    bodyParsed: fields !== null,
    companyMatches: matches("company_id", companyId),
    emailMatches: matches("txtEmail", email),
    namePresent: singleValuePresent("txtName"),
    userTypePresent: singleValuePresent("cboUserType"),
    groupFieldPresent: fields?.has("cboGroupMembership") ?? false,
    groupCount: selectedGroups.filter((value) => typeof value === "string" && value.trim()).length,
    selectedGroupMatches: fields !== null && (groupId === undefined ? selectedGroups.length === 0 : matches("cboGroupMembership", groupId)),
    duplicatesSafe: duplicates.length === 1 && ["", "false", "False", "0"].includes(duplicates[0]),
    csrfFieldPresent: fields ? Array.from(fields.keys()).some((key) => csrfName.test(key) && hasValue(key)) : false,
    csrfHeaderPresent: Object.keys(headers).some((name) => csrfName.test(name) && Boolean(headers[name])),
    xhr: transport === "xhr" && ajaxMarker(headers),
    ...(completeHeaders ? {
      csrfCookieAttached: (completeHeaders.cookie ?? "").split(";").some((cookie) => csrfName.test(cookie.split("=", 1)[0].trim())),
    } : {}),
  };
}
export function createProvisioningBrowser({
  chromium,
  authenticateAdmin,
  withCompanySession,
  companyId,
  executablePath,
}) {
  const directoryUrl = companyDirectoryUrl(companyId);
  const formUrl = `${origin}/User?company_id=${companyId}`;
  const bootstrapUrl = `${origin}/User/CurrentUserInfo?company_id=${companyId}`;

  async function withinContext(page, context, action, { readOnly, authenticatedDirectory }) {
    let invitation;
    let attempted = false;
    let bootstrapAttempted = false;
    let sealed = false;
    let assetCount = 0;
    const submission = { request: null, forwardFailed: false, networkFailure: null };
    await context.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      const preparedPage = () => {
        try {
          return page.url() === formUrl && req.frame() === page.mainFrame();
        } catch {
          return false;
        }
      };
      if (!sealed && !bootstrapAttempted && url.href === bootstrapUrl && req.method() === "POST" &&
        !req.isNavigationRequest() && ["xhr", "fetch"].includes(req.resourceType()) && !req.postDataBuffer()?.length &&
        preparedPage()) {
        bootstrapAttempted = true;
        try {
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 12000 });
          submission.bootstrapStatus = response.status();
          if (response.ok() && /^application\/json\s*(?:;|$)/i.test(response.headers()["content-type"] ?? "")) {
            await response.json();
            return await route.fulfill({ response });
          }
        } catch {
          // Authentication and response values stay in this browser session.
        }
        return route.abort().catch(() => {});
      }
      if (invitation && !attempted && isInvitationRequest(req)) {
        if (readOnly) {
          try {
            if (preparedPage()) {
              attempted = true;
              await invitation.inspect(req);
            }
          } catch {
            // Only the prepared page may contribute diagnostics.
          } finally {
            await route.abort().catch(() => {});
          }
          return;
        }
        attempted = true;
        if (!preparedPage() || req.isNavigationRequest() ||
          req.resourceType() !== "xhr" || !ajaxMarker(req.headers())) {
          invitation.observe(null);
          return route.abort();
        }
        if (invitation.repair) {
          const shape = await inspectInvitationRequest(req, invitation.repair).catch(() => null);
          if (!shape?.bodyParsed || !shape.companyMatches || !shape.emailMatches || !shape.namePresent ||
            !shape.userTypePresent || !shape.duplicatesSafe || !shape.selectedGroupMatches || shape.groupCount !== 1) {
            invitation.observe(null);
            return route.abort();
          }
        }
        const allowed = await invitation.authorize().catch(() => false);
        if (!allowed || (invitation.repair && !preparedPage())) {
          invitation.observe(null);
          return route.abort();
        }
        submission.request = req;
        if (invitation.repair) {
          try {
            const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 12000 });
            if (response.ok()) await route.fulfill({ response });
            else await route.abort().catch(() => {});
            invitation.observeResponse(response);
          } catch (error) {
            submission.forwardFailed = true;
            invitation.observeResponse(null, error);
            await route.abort().catch(() => {});
          }
          return;
        }
        invitation.observe(req);
        try {
          return await route.continue();
        } catch {
          submission.forwardFailed = true;
          return route.abort().catch(() => {});
        }
      }
      if (readOnly || authenticatedDirectory) {
        try {
          const navigation = req.method() === "GET" && req.isNavigationRequest() &&
            req.frame() === page.mainFrame() && [directoryUrl, formUrl].includes(url.href);
          const asset = !req.isNavigationRequest() && assetCount < 192 && isStaticRead(req, url);
          if (!sealed && (navigation || asset)) {
            assetCount = navigation ? 0 : assetCount + 1;
            const headers = url.origin === origin ? undefined : { ...req.headers(), cookie: "", authorization: "", referer: origin };
            const response = await route.fetch({ headers, maxRedirects: 0, maxRetries: 0, timeout: 12000 });
            if (response.ok()) return await route.fulfill({ response });
          }
        } catch {
          // Keep the browser output and failures private.
        }
        return route.abort().catch(() => {});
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
    if (readOnly || authenticatedDirectory) await context.routeWebSocket("**/*", (socket) => socket.close());
    page.on("requestfailed", (request) => {
      if (request !== submission.request) return;
      const failure = request.failure()?.errorText;
      submission.networkFailure = /^net::ERR_[A-Z0-9_]{1,64}$/.test(failure ?? "")
        ? failure
        : "browser_request_failed";
    });
    page.setDefaultTimeout(12000);
    return action({
      page,
      arm: (handlers) => { invitation = handlers; },
      seal: () => { sealed = true; },
      submission,
      authenticatedDirectory,
    });
  }

  async function withAdmin(action, { readOnly = false, requireCompanySession = false } = {}) {
    let browser;
    try {
      if (requireCompanySession && !withCompanySession) throw Error("A verified company session is required");
      if ((readOnly || requireCompanySession) && withCompanySession) {
        return await withCompanySession(async ({ page, context, companyId: sessionCompanyId }) => {
          if (sessionCompanyId !== companyId || page.url() !== directoryUrl || page.context() !== context ||
            context.pages().length !== 1 || context.serviceWorkers().length) throw Error("Unverified company session");
          return withinContext(page, context, action, { readOnly, authenticatedDirectory: true });
        });
      }
      const cookies = await authenticateAdmin();
      browser = await chromium.launch({
        headless: true,
        ...(executablePath ? { executablePath } : {}),
      });
      const context = await browser.newContext({ serviceWorkers: "block" });
      await context.addCookies(cookies.map((c) => ({ ...c, expires: c.expires ? c.expires / 1000 : -1 })));
      return await withinContext(await context.newPage(), context, action, { readOnly, authenticatedDirectory: false });
    } catch {
      throw Error("Displayr provisioning browser unavailable");
    } finally {
      await browser?.close().catch(() => {});
    }
  }

  function inspectDirectory(page, email, authenticatedDirectory) {
    // The authenticator already loaded and verified this exact company page.
    const directoryPage = authenticatedDirectory ? {
      goto: async (url) => ({ ok: () => page.url() === url }),
      url: page.url.bind(page),
      waitForFunction: page.waitForFunction.bind(page),
      evaluate: page.evaluate.bind(page),
    } : page;
    return inspectCompanyDirectory(directoryPage, { companyId, email });
  }

  async function openInvitationForm(page) {
    const response = await page.goto(formUrl, { waitUntil: "domcontentloaded" });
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

  function waitForInvitationAjax(page) {
    return page.waitForFunction(() => {
      const form = document.querySelector("#administer-user-form");
      if (!(form instanceof HTMLFormElement) || form !== document.querySelector("#txtEmail")?.form) return false;
      const events = window.jQuery?._data?.(form, "events");
      const bound = (type) => events?.[type]?.some((event) =>
        typeof event.handler === "function" && event.namespace?.split(".").includes("form-plugin"),
      );
      return Boolean(bound("submit") && bound("click"));
    }, undefined, { timeout: 12000 });
  }

  function prepareInvitation(page, { email, fullName }, groups = []) {
    return prepareDisplayrInvitation(page, {
      companyId,
      email,
      fullName,
      groups,
      notes: "Managed EcoFocus portal viewer",
    });
  }

  async function selectedInvitationGroups(select, groupId) {
    if (groupId === undefined) return [];
    if (typeof groupId !== "string" || !/^[1-9][0-9]{0,15}$/.test(groupId) ||
      ["2886362", "2886363", "2886364"].includes(groupId)) throw Error("Invalid inspection group");
    await select.locator(`option[value="${groupId}"]`).first().waitFor({ state: "attached" });
    const label = await select.evaluate((control, id) => {
      const options = [...control.options].filter((option) => option.value === id);
      const [option] = options;
      const optionGroup = option?.closest("optgroup");
      return options.length === 1 && !option.disabled && !option.hidden && getComputedStyle(option).display !== "none" &&
        !optionGroup?.disabled && !optionGroup?.hidden ? option.textContent.trim() : "";
    }, groupId);
    if (!label) throw Error("Inspection group unavailable");
    // The control plane supplies an approved group ID for an inspection or a fenced repair.
    return [{ id: groupId, label, viewOnlyVerified: true, dashboardAccessVerified: true }];
  }

  return {
    inspect: (email) =>
      withAdmin(({ page, authenticatedDirectory }) => inspectDirectory(page, email, authenticatedDirectory), { readOnly: true }),
    async inspectInvitationSubmission(details) {
      const report = { stage: "administrator_browser" };
      let browserSubmission;
      try {
        return await withAdmin(async ({ page, arm, authenticatedDirectory, seal, submission }) => {
          browserSubmission = submission;
          report.stage = "directory";
          const { status } = await inspectDirectory(page, details.email, authenticatedDirectory);
          report.directoryStatus = status;
          if (status !== "absent") return report;

          report.stage = "open_form";
          await openInvitationForm(page);
          report.stage = "form_hydration";
          report.ajaxReady = false;
          await waitForInvitationAjax(page);
          report.ajaxReady = true;
          const select = page.locator("#cboGroupMembershipSelect");
          await select.waitFor({ state: "attached" });
          const group = await select.evaluate((select) => ({
            groupRequired: select.required,
            initialGroupCount: select.selectedOptions.length,
          }));
          Object.assign(report, group);
          report.csrfCookiePresent = (await page.context().cookies(origin + "/User/AjaxNewUser"))
            .some((cookie) => csrfName.test(cookie.name));

          report.stage = "prepare_form";
          const groups = await selectedInvitationGroups(select, details.groupId);
          seal();
          await prepareInvitation(page, details, groups);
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
              selectedGroupMatches: expected.groupId === undefined ? !fields.has("cboGroupMembership") : matches("cboGroupMembership", expected.groupId),
              duplicatesSafe: ["", "false", "False", "0"].some((value) => matches("duplicates_ok", value)),
              csrfFieldPresent: Array.from(fields.keys()).some(
                (key) => /[cx]srf|anti.?forgery|verificationtoken/i.test(key) && hasValue(key),
              ),
            };
          }, { companyId, email: details.email, groupId: details.groupId });
          Object.assign(report, snapshot);

          report.stage = "save_capture";
          const captured = Promise.withResolvers();
          // This branch always aborts the invitation POST at the browser boundary.
          arm({
            inspect: async (request) => captured.resolve(await inspectInvitationRequest(
              request, { companyId, email: details.email, groupId: details.groupId },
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
            return shape ? Object.assign(report, shape, { stage: "captured" }) : report;
          } finally {
            clearTimeout(timer);
          }
        }, { readOnly: true });
      } catch {
        return report;
      } finally {
        if (browserSubmission?.bootstrapStatus !== undefined) report.bootstrapStatus = browserSubmission.bootstrapStatus;
      }
    },
    invite: ({ email, fullName, approvedGroupId }, authorizeSubmission) =>
      withAdmin(async ({ page, arm, seal, submission, authenticatedDirectory }) => {
        // Recheck just before creation; never reuse a stale absent result.
        const account = await inspectDirectory(page, email, authenticatedDirectory);
        if (account.status !== "absent")
          throw Error("Existing or unknown identity");
        await openInvitationForm(page);
        await waitForInvitationAjax(page);
        const groups = await selectedInvitationGroups(page.locator("#cboGroupMembershipSelect"), approvedGroupId);
        seal();
        await prepareInvitation(page, { email, fullName }, groups);
        // Standard invitations start with zero report groups. Only a fenced repair can carry a verified group.
        const attempt = Promise.withResolvers();
        const outcome = attempt.promise.then(
          (response) => ({ response }),
          (error) => ({ error }),
        );
        arm({
          authorize: authorizeSubmission,
          repair: approvedGroupId === undefined ? null : { companyId, email, groupId: approvedGroupId },
          observe: (request) => {
            // The portal's authorization round trips precede Displayr's response window.
            attempt.resolve(request
              ? page.waitForResponse((response) => response.request() === request)
              : null);
          },
          observeResponse: (response, error) => error ? attempt.reject(error) : attempt.resolve(response),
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
      }, { requireCompanySession: approvedGroupId !== undefined }),
  };
}
