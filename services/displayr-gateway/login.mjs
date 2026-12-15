import { lstat, readFile, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { companyDirectoryUrl, isCompanyDirectory, waitForCompanyDirectoryControls } from './account-directory.mjs';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const origin = 'https://app.displayr.com';
const loginPath = /^\/Login\/?$/i;

export async function readViewerSecrets(filename) {
  if (!filename || !path.isAbsolute(filename)) throw new Error('Absolute viewer secret path required');
  const info = await lstat(filename);
  const resolved = await realpath(filename);
  const relative = path.relative(repository, resolved);
  if (!info.isFile() || (info.mode & 0o077) || (!relative.startsWith(`..${path.sep}`) && relative !== '..')) {
    throw new Error('Viewer secrets require a private regular file outside the repository');
  }
  return parseViewerSecrets(await readFile(resolved, 'utf8'));
}

export function parseViewerSecrets(raw) {
  let config;
  try { config = JSON.parse(raw); } catch { throw new Error('Invalid viewer configuration'); }
  if (!config?.viewers || typeof config.viewers !== 'object' || Array.isArray(config.viewers)) throw new Error('Invalid viewer configuration');
  const emails = new Set();
  const viewers = new Map();
  for (const [userId, viewer] of Object.entries(config.viewers)) {
    if (!userId || typeof viewer?.email !== 'string' || typeof viewer?.password !== 'string' || !viewer.password) throw new Error('Invalid viewer configuration');
    const email = viewer.email.trim().toLowerCase();
    if (!email.includes('@') || emails.has(email)) throw new Error('Each portal user requires a distinct Displayr viewer');
    emails.add(email);
    viewers.set(userId, { email, password: viewer.password });
  }
  return viewers;
}

export function classifyLoginPage(text) {
  return {
    credentialsRejected: /(?:invalid|incorrect|wrong)\s+(?:email|password|credentials)|(?:log\s*in|sign\s*in)\s+failed|check\s+(?:your\s+)?email\s+(?:address\s+)?and\s+password/i.test(text),
    verificationRequested: /verify\s+(?:that\s+)?you\s+are\s+(?:a\s+)?human|verification\s+code|two.factor\s+authentication|unusual\s+(?:traffic|activity)/i.test(text),
    rateLimited: /too\s+many\s+(?:attempts|requests)|temporarily\s+locked/i.test(text),
  };
}

function isCompanyLogin(url, companyId) {
  const companies = url.searchParams.getAll('company_id');
  const redirects = url.searchParams.getAll('redir');
  return loginPath.test(url.pathname) &&
    !url.username && !url.password &&
    companies.length === 1 && companies[0] === companyId &&
    redirects.length === 1 && isCompanyDirectory(new URL(redirects[0], origin), companyId);
}

export function createBrowserAuthenticator({ chromium, viewers, executablePath, adminCompanyId, inspectCompanyPage }) {
  const directory = adminCompanyId === undefined ? null : companyDirectoryUrl(adminCompanyId);
  return async (userId, companyAction) => {
    const credentials = viewers.get(userId);
    if (!credentials) throw new Error('No Displayr viewer mapped');
    if (companyAction !== undefined && (!directory || typeof companyAction !== 'function')) {
      throw new Error('A verified Displayr company session is required');
    }
    // A new browser/context prevents credentials, storage and saved work from
    // leaking across different viewer identities. No screenshots/tracing/state.
    let browser;
    let page;
    let loginPostStatus = null;
    let stage = 'browser_start';
    try {
      browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
      stage = 'browser_context';
      const context = await browser.newContext(companyAction || inspectCompanyPage ? { serviceWorkers: 'block' } : {});
      page = await context.newPage();
      page.on('response', response => {
        const url = new URL(response.url());
        if (url.origin === origin && loginPath.test(url.pathname) && response.request().method() === 'POST') loginPostStatus = response.status();
      });
      page.setDefaultTimeout(15_000);
      stage = 'login_page';
      await page.goto(directory || origin + '/Login', { waitUntil: 'domcontentloaded' });
      const loginPage = new URL(page.url());
      if (loginPage.origin !== origin || (directory && !isCompanyLogin(loginPage, adminCompanyId))) {
        throw new Error('Unexpected login page');
      }
      stage = 'login_form';
      await page.getByRole('textbox', { name: 'Email', exact: true }).fill(credentials.email);
      await page.getByRole('textbox', { name: 'Password', exact: true }).fill(credentials.password);
      stage = 'login_submit';
      await page.getByRole('button', { name: 'Log in', exact: true }).click();
      stage = 'login_completion';
      await page.waitForURL(url => url.origin === origin && !loginPath.test(url.pathname), { timeout: 20_000 });
      stage = 'login_destination';
      const destination = new URL(page.url());
      const reachedDirectory = directory && isCompanyDirectory(destination, adminCompanyId);
      if (destination.origin !== origin || (!reachedDirectory && !/^\/(?:Files|MyReports|Dashboard)\/?$/i.test(destination.pathname))) {
        throw new Error('Interactive authentication required');
      }
      if (directory) {
        stage = 'company_directory';
        // Verify the authenticated directory even if Displayr ignored its return URL.
        const response = await page.goto(directory, { waitUntil: 'domcontentloaded' });
        if (!response?.ok() || !isCompanyDirectory(new URL(page.url()), adminCompanyId)) {
          throw new Error('Displayr company directory unavailable');
        }
        await waitForCompanyDirectoryControls(page, adminCompanyId, { requireNewUser: true });
        if (!isCompanyDirectory(new URL(page.url()), adminCompanyId)) {
          throw new Error('Unexpected Displayr company directory');
        }
      }
      if (companyAction) {
        stage = 'company_action';
        return await companyAction({ page, context, companyId: adminCompanyId });
      }
      stage = 'session_cookies';
      const cookies = (await context.cookies(origin + '/')).map(cookie => ({
        name: cookie.name, value: cookie.value, domain: cookie.domain, path: cookie.path, secure: cookie.secure,
        ...(cookie.expires > 0 ? { expires: cookie.expires * 1000 } : {}),
      }));
      if (directory && inspectCompanyPage) {
        await inspectCompanyPage({ page, context, companyId: adminCompanyId }).catch(() => {});
      }
      return cookies;
    } catch (error) {
      if (stage === 'company_action') throw error;
      // Playwright exceptions can include filled field values. Only fixed
      // stages and a timeout flag are safe to emit; never log the exception.
      console.error('[displayr-gateway] viewer sign-in failed', { stage, timeout: error?.name === 'TimeoutError' });
      if (stage === 'login_completion' && page && !page.isClosed()) {
        try {
          const signals = classifyLoginPage(await page.locator('body').innerText({ timeout: 2000 }));
          console.error('[displayr-gateway] login result', { loginPostStatus, ...signals });
        } catch { console.warn('[displayr-gateway] login result unavailable'); }
      }
      throw new Error('Displayr viewer sign-in could not be completed');
    } finally {
      if (browser) {
        try { await browser.close(); }
        catch { console.warn('[displayr-gateway] browser cleanup failed'); }
      }
    }
  };
}
