import { lstat, readFile, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repository = fileURLToPath(new URL('../../', import.meta.url));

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

export function createBrowserAuthenticator({ chromium, viewers, executablePath }) {
  return async userId => {
    const credentials = viewers.get(userId);
    if (!credentials) throw new Error('No Displayr viewer mapped');
    // A new browser/context prevents credentials, storage and saved work from
    // leaking across different viewer identities. No screenshots/tracing/state.
    let browser;
    let page;
    let loginPostStatus = null;
    let stage = 'browser_start';
    try {
      browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
      stage = 'browser_context';
      const context = await browser.newContext();
      page = await context.newPage();
      page.on('response', response => {
        const url = new URL(response.url());
        if (url.origin === 'https://app.displayr.com' && /^\/Login\/?$/i.test(url.pathname) && response.request().method() === 'POST') loginPostStatus = response.status();
      });
      page.setDefaultTimeout(15_000);
      stage = 'login_page';
      await page.goto('https://app.displayr.com/Login', { waitUntil: 'domcontentloaded' });
      if (new URL(page.url()).origin !== 'https://app.displayr.com') throw new Error('Unexpected identity provider');
      stage = 'login_form';
      await page.getByRole('textbox', { name: 'Email', exact: true }).fill(credentials.email);
      await page.getByRole('textbox', { name: 'Password', exact: true }).fill(credentials.password);
      stage = 'login_submit';
      await page.getByRole('button', { name: 'Log in', exact: true }).click();
      stage = 'login_completion';
      await page.waitForURL(url => url.origin === 'https://app.displayr.com' && !/^\/Login\/?$/i.test(url.pathname), { timeout: 20_000 });
      // Displayr can finish sign-in in the Files library or a report view.
      stage = 'login_destination';
      const destination = new URL(page.url());
      if (destination.origin !== 'https://app.displayr.com' || !/^\/(?:Files|MyReports|Dashboard)\/?$/i.test(destination.pathname)) {
        throw new Error('Interactive authentication required');
      }
      stage = 'session_cookies';
      return (await context.cookies('https://app.displayr.com/')).map(cookie => ({
        name: cookie.name, value: cookie.value, domain: cookie.domain, path: cookie.path, secure: cookie.secure,
        ...(cookie.expires > 0 ? { expires: cookie.expires * 1000 } : {}),
      }));
    } catch (error) {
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
