import { inspectCompanyDirectory } from "./account-directory.mjs";
import { prepareDisplayrInvitation } from "./invitation-form.mjs";
const origin = "https://app.displayr.com";
const isInvitationRequest = (request) =>
  request.method() === "POST" && request.url() === origin + "/User/AjaxNewUser";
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
      return await action(page, (authorize, observe) => {
        invitation = { authorize, observe };
      }, submission);
    } catch {
      throw Error("Displayr provisioning browser unavailable");
    } finally {
      await browser?.close().catch(() => {});
    }
  }
  return {
    inspect: (email) =>
      withAdmin((page) => inspectCompanyDirectory(page, { companyId, email })),
    invite: ({ email, fullName }, authorizeSubmission) =>
      withAdmin(async (page, arm, submission) => {
        // Recheck just before creation; never reuse a stale absent result.
        const account = await inspectCompanyDirectory(page, {
          companyId,
          email,
        });
        if (account.status !== "absent")
          throw Error("Existing or unknown identity");
        await page.goto(`${origin}/User?company_id=${companyId}`, {
          waitUntil: "domcontentloaded",
        });
        await page.locator("#btnSave").waitFor({ state: "visible" });
        await prepareDisplayrInvitation(page, {
          companyId,
          email,
          fullName,
          groups: [],
          notes: "Managed EcoFocus portal viewer",
        });
        // Start with zero report groups. Permission sync grants only current assignments
        // after successful activation and independent credential verification.
        const attempt = Promise.withResolvers();
        const outcome = attempt.promise.then(
          (response) => ({ response }),
          (error) => ({ error }),
        );
        arm(authorizeSubmission, (request) => {
          // The portal's authorization round trips precede Displayr's response window.
          attempt.resolve(request
            ? page.waitForResponse((response) => response.request() === request)
            : null);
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
