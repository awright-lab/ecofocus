import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createBrowserAuthenticator, classifyLoginPage } from '../login.mjs';

const viewers = new Map([['test-viewer', { email: 'viewer@example.com', password: 'test-password-never-log' }]]);

function loginDestinationFixture(destination, finalDestination = destination) {
  const events = [];
  let location = 'https://app.displayr.com/Login';
  const cookie = { name: 'fixture-login', value: 'fixture-cookie', domain: 'app.displayr.com', path: '/', secure: true };
  const page = {
    on() {},
    setDefaultTimeout() {},
    url() { return location; },
    async goto(url) {
      assert.equal(url, 'https://app.displayr.com/Login');
      location = url;
    },
    getByRole(role) {
      if (role === 'textbox') return { async fill() {} };
      assert.equal(role, 'button');
      return { async click() { location = destination; } };
    },
    async waitForURL(matches) {
      assert.equal(matches(new URL(location)), true);
      location = finalDestination;
    },
  };
  const context = {
    async newPage() { return page; },
    async cookies(url) {
      events.push(['cookies', url]);
      return [cookie];
    },
  };
  const chromium = {
    async launch() {
      return {
        async newContext() { return context; },
        async close() { events.push(['closed']); },
      };
    },
  };
  return { authenticate: createBrowserAuthenticator({ viewers, chromium }), cookie, events };
}

test('authenticated Files landing returns Displayr session cookies and closes the browser', async () => {
  const { authenticate, cookie, events } = loginDestinationFixture('https://app.displayr.com/Files');
  assert.deepEqual(await authenticate('test-viewer'), [cookie]);
  assert.deepEqual(events, [['cookies', 'https://app.displayr.com/'], ['closed']]);
});

test('an unexpected same-origin login landing closes the browser without reading cookies', async t => {
  const log = t.mock.method(console, 'error', () => {});
  const { authenticate, events } = loginDestinationFixture('https://app.displayr.com/MyAccount');
  await assert.rejects(authenticate('test-viewer'), { message: 'Displayr viewer sign-in could not be completed' });
  assert.deepEqual(events, [['closed']]);
  assert.deepEqual(log.mock.calls[0].arguments, ['[displayr-gateway] viewer sign-in failed', { stage: 'login_destination', timeout: false }]);
});

test('a post-login redirect away from Displayr does not allow a cookie read', async t => {
  t.mock.method(console, 'error', () => {});
  const { authenticate, events } = loginDestinationFixture(
    'https://app.displayr.com/Files',
    'https://identity.example.test/Files',
  );
  await assert.rejects(authenticate('test-viewer'), { message: 'Displayr viewer sign-in could not be completed' });
  assert.deepEqual(events, [['closed']]);
});

const adminCompanyId = '984256';
const directoryPath = `/MyAccount?company_id=${adminCompanyId}&tab=company`;
const directoryUrl = `https://app.displayr.com${directoryPath}`;

function adminLoginFixture({
  loginCompanyId = adminCompanyId,
  returnPath = directoryPath,
  landing = directoryUrl,
  directoryStatus = 200,
  managementLinks = [{ href: `https://app.displayr.com/User?company_id=${adminCompanyId}` }],
  latestUrl = directoryUrl,
} = {}) {
  const events = [];
  const login = new URL('/Login', directoryUrl);
  login.searchParams.set('company_id', loginCompanyId);
  login.searchParams.set('redir', returnPath);
  const cookie = { name: 'fixture-admin', value: 'fixture-cookie', domain: 'app.displayr.com', path: '/', secure: true };
  let location = 'about:blank';
  let navigationCount = 0;
  let directoryVerified = false;
  const page = {
    on() {},
    setDefaultTimeout() {},
    isClosed() { return false; },
    url() { return location; },
    async goto(url) {
      events.push(['navigate', url]);
      navigationCount += 1;
      assert.equal(url, directoryUrl);
      assert(navigationCount <= 2, 'Administrator navigation must remain bounded');
      location = navigationCount === 1 ? login.href : directoryUrl;
      const status = navigationCount === 1 ? 200 : directoryStatus;
      return { ok: () => status >= 200 && status < 300, status: () => status, url: () => location };
    },
    getByRole(role, { name, exact }) {
      assert.equal(exact, true);
      if (role === 'textbox') {
        assert(['Email', 'Password'].includes(name));
        return { async fill(value) {
          assert.equal(value, name === 'Email' ? 'viewer@example.com' : 'test-password-never-log');
          events.push(['fill', name]);
        } };
      }
      assert.equal(role, 'button');
      assert.equal(name, 'Log in');
      return { async click() {
        events.push(['submit']);
        location = landing;
      } };
    },
    async waitForURL(matches) {
      if (!matches(new URL(location))) {
        const error = new Error('Fixture did not reach an approved landing');
        error.name = 'TimeoutError';
        throw error;
      }
    },
    locator() { return { async innerText() { return 'Verify you are human'; } }; },
    async waitForFunction(predicate, args) {
      events.push(['verify-controls']);
      assert.equal(navigationCount, 2);
      assert.equal(location, directoryUrl);
      const document = {
        querySelectorAll: () => managementLinks.map(({ href, hidden }) => ({
          href,
          getClientRects: () => hidden ? [] : [{}],
        })),
      };
      if (!runInNewContext(`(${predicate})(args)`, { args, document, URL })) {
        const error = new Error('Fixture management controls missing');
        error.name = 'TimeoutError';
        throw error;
      }
      directoryVerified = true;
      location = latestUrl;
    },
  };
  const chromium = {
    async launch() {
      return {
        async newContext() {
          return {
            async newPage() { return page; },
            async cookies(url) {
              assert(directoryVerified);
              events.push(['cookies', url]);
              return [cookie];
            },
          };
        },
        async close() { events.push(['closed']); },
      };
    },
  };
  return { authenticate: createBrowserAuthenticator({ viewers, chromium, adminCompanyId }), cookie, events };
}

test('administrator login verifies a fresh company directory after either accepted landing', async () => {
  for (const landing of [directoryUrl, 'https://app.displayr.com/Files']) {
    const { authenticate, cookie, events } = adminLoginFixture({ landing });
    assert.deepEqual(await authenticate('test-viewer'), [cookie], landing);
    assert.deepEqual(events, [
      ['navigate', directoryUrl],
      ['fill', 'Email'],
      ['fill', 'Password'],
      ['submit'],
      ['navigate', directoryUrl],
      ['verify-controls'],
      ['cookies', 'https://app.displayr.com/'],
      ['closed'],
    ], landing);
  }
});

test('administrator credentials are not entered after a wrong-company or wrong-return login redirect', async t => {
  t.mock.method(console, 'error', () => {});
  for (const options of [
    { loginCompanyId: '123456' },
    { returnPath: '/MyAccount?company_id=123456&tab=company' },
  ]) {
    const { authenticate, events } = adminLoginFixture(options);
    await assert.rejects(authenticate('test-viewer'), { message: 'Displayr viewer sign-in could not be completed' });
    assert.deepEqual(events, [['navigate', directoryUrl], ['closed']]);
  }
});

test('administrator login fails without cookies after a challenge or unverified company directory', async t => {
  t.mock.method(console, 'error', () => {});
  const wrongControls = [
    { href: 'https://app.displayr.com/User?company_id=123456' },
    { href: `https://app.displayr.com/User?company_id=${adminCompanyId}&user_id=123` },
    { href: `https://app.displayr.com/User?company_id=${adminCompanyId}`, hidden: true },
  ];
  for (const [options, expectedTail] of [
    [{ landing: 'https://app.displayr.com/Verify' }, []],
    [{ directoryStatus: 503 }, [['navigate', directoryUrl]]],
    [{ managementLinks: wrongControls }, [['navigate', directoryUrl], ['verify-controls']]],
    [{ latestUrl: 'https://app.displayr.com/MyAccount?company_id=123456&tab=company' }, [['navigate', directoryUrl], ['verify-controls']]],
  ]) {
    const { authenticate, events } = adminLoginFixture(options);
    await assert.rejects(authenticate('test-viewer'), { message: 'Displayr viewer sign-in could not be completed' });
    assert.deepEqual(events, [
      ['navigate', directoryUrl],
      ['fill', 'Email'],
      ['fill', 'Password'],
      ['submit'],
      ...expectedTail,
      ['closed'],
    ], JSON.stringify(options));
  }
});

test('browser startup errors are redacted and identify the failed stage', async t => {
  const log = t.mock.method(console, 'error', () => {});
  const authenticate = createBrowserAuthenticator({ viewers, chromium: {
    launch: async () => { throw new Error('test-password-never-log'); },
  } });
  await assert.rejects(authenticate('test-viewer'), { message: 'Displayr viewer sign-in could not be completed' });
  assert.deepEqual(log.mock.calls[0].arguments, ['[displayr-gateway] viewer sign-in failed', { stage: 'browser_start', timeout: false }]);
});

test('login navigation timeout is reported without raw exception content and closes the browser', async t => {
  const log = t.mock.method(console, 'error', () => {});
  let closed = false;
  const page = { on() {}, setDefaultTimeout() {}, async goto() {
    const error = new Error('test-password-never-log');
    error.name = 'TimeoutError';
    throw error;
  } };
  const authenticate = createBrowserAuthenticator({ viewers, chromium: { async launch() {
    return { async newContext() { return { async newPage() { return page; } }; }, async close() { closed = true; } };
  } } });
  await assert.rejects(authenticate('test-viewer'), { message: 'Displayr viewer sign-in could not be completed' });
  assert.equal(closed, true);
  assert.deepEqual(log.mock.calls[0].arguments, ['[displayr-gateway] viewer sign-in failed', { stage: 'login_page', timeout: true }]);
});

test('page diagnostics emit only flags, never page text or credentials', () => {
  const rejected = classifyLoginPage('Log in failed. Check your email address and password. viewer@example.com test-password-never-log');
  assert.deepEqual(rejected, { credentialsRejected: true, verificationRequested: false, rateLimited: false });
  assert.equal(classifyLoginPage('Verify you are human').verificationRequested, true);
  assert.equal(classifyLoginPage('Too many attempts').rateLimited, true);
  assert.deepEqual(classifyLoginPage('Email Password Log in Forgot your password?'), { credentialsRejected: false, verificationRequested: false, rateLimited: false });
});
